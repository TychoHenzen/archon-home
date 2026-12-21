// assess.md's rules 2 to 7 on a root's open pull request, and what they read
// of it. Pure, like assess-rules.mjs, which calls them.
import { decided, short, undecided } from "./assess-verdicts.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { selectHandoff } = await importDodGuard("lib", "handoff-comments.mjs");
const { readPreflightCheckpoint } = await importDodGuard("lib", "preflight-checkpoint.mjs");
const { existingReview } = await importDodGuard("skills", "review-pr", "scripts", "lib", "posted-review.mjs");
const { markdownSection, markedLines } = await importDodGuard("lib", "acceptance-criteria.mjs");
const { ORDINARY_DECLARATION } = await importDodGuard(
  "skills",
  "complete-pr",
  "scripts",
  "lib",
  "ordinary-evidence.mjs",
);

// A check run's conclusions that mean it failed. A cancelled required check
// blocks the merge as a failed one does.
const FAILED_RUN = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const FAILED_STATUS = new Set(["FAILURE", "ERROR"]);
// Rule 3 on the structured path: the handoff's `## Preflight checkpoint` has
// rows, all bound to the head. A pending row bound to the head still counts as
// converged: complete-pr refreshes it, so pending checks are no reason to
// submit again. Returns true, false, or an error text.
function checkpointAtHead({ comments, login }, head) {
  const picked = selectHandoff(comments, login);
  if (picked.errors) {
    return picked.errors.join("; ");
  }
  const handoff = comments.find((comment) => comment.id === picked.keep.id);
  const read = readPreflightCheckpoint(String(handoff?.body ?? ""));
  if (read.error) {
    return read.error;
  }
  const rows = read.absent ? [] : read.rows;
  return rows.length > 0 && rows.every((row) => String(row?.headSha ?? "").toLowerCase() === head.toLowerCase());
}

// Rule 3 on the ordinary path: the pull request's `## Convergence` declares it.
function declaresOrdinary(pull) {
  const convergence = markedLines(markdownSection(pull.body ?? "", "Convergence"));
  return convergence.some((line) => !line.fenced && line.text.trim().startsWith(ORDINARY_DECLARATION));
}

// Every unresolved thread's GH-<id>, the id of its first comment, whoever wrote it.
export function unresolvedThreads(pull) {
  const open = pull.reviewThreads.nodes.filter((thread) => !thread.isResolved);
  const ids = open.map((thread) => thread.comments.nodes[0]?.databaseId);
  return ids.every(Number.isInteger) ? ids.map((id) => `GH-${id}`) : null;
}

const contextName = (context) => context.name ?? context.context ?? "";
const contextTime = (context) => Date.parse(context.startedAt ?? context.createdAt ?? "") || 0;

function failedContext(context) {
  return context.__typename === "StatusContext" ? FAILED_STATUS.has(context.state) : FAILED_RUN.has(context.conclusion);
}

// The required checks that failed at the head. ASSUMPTION: a check rerun at
// the same head replaces the earlier result, so only the newest context of
// each name counts.
function failedChecks(checks) {
  const newest = new Map();
  for (const context of checks.contexts.nodes.filter((node) => node.isRequired === true)) {
    const name = contextName(context);
    const seen = newest.get(name);
    if (seen === undefined || contextTime(context) >= contextTime(seen)) {
      newest.set(name, context);
    }
  }
  return [...newest.values()].filter(failedContext).map(contextName);
}

// The review, threads and checks a rule reads, when GitHub returned less than
// all of them.
const reviewsCut = (pull) => pull.reviews.pageInfo.hasNextPage || pull.reviewThreads.pageInfo.hasNextPage;
const checksCut = (pull, checks) =>
  checks === null || checks.oid !== pull.headRefOid || checks.contexts.pageInfo.hasNextPage;

export function partly(pull, checks) {
  if (reviewsCut(pull)) {
    return `#${pull.number} has more than 100 reviews or review threads`;
  }
  if (checksCut(pull, checks)) {
    return `the required checks at #${pull.number}'s head could not be read whole`;
  }
  return "";
}

export const threadWithoutComment = (pull) => `#${pull.number} has an unresolved thread with no comment`;

// Each rule of assess.md on an open pull request takes what was read and the
// path, and returns its decision, or null when the next rule decides.
function mergeRule(state) {
  const { pull } = state;
  if (pull.mergeable === "CONFLICTING") {
    return decided("conflict-triage", state, `#${pull.number} conflicts with its base`);
  }
  if (pull.mergeable !== "MERGEABLE") {
    return undecided(`GitHub reports #${pull.number}'s mergeability as ${pull.mergeable}`);
  }
  return null;
}

function checkpointRule(state) {
  const { facts, pull } = state;
  const converged = checkpointAtHead(facts, pull.headRefOid);
  if (typeof converged === "string") {
    return undecided(`#${facts.issue}'s handoff could not be read: ${converged}`);
  }
  const reason = `the handoff has no preflight checkpoint at ${short(pull.headRefOid)}`;
  return converged ? null : decided("submit-draft-pr", state, reason);
}

function declarationRule(state) {
  const reason = `#${state.pull.number}'s Convergence lacks "${ORDINARY_DECLARATION}"`;
  return declaresOrdinary(state.pull) ? null : decided("submit-draft-pr", state, reason);
}

const convergenceRule = (state) => (state.path === "structured" ? checkpointRule(state) : declarationRule(state));

function wholeReadRule({ facts, pull }) {
  const missing = partly(pull, facts.checks);
  return missing ? undecided(missing) : null;
}

function reviewRule(state) {
  const { pull } = state;
  const reviews = pull.reviews.nodes.map((review) => ({ id: review.databaseId, body: review.body }));
  const reason = `#${pull.number} converged at ${short(pull.headRefOid)} and has no review-pr review`;
  return existingReview(reviews).found ? null : decided("review-pr", state, reason);
}

function threadRule(state) {
  const { pull } = state;
  const threads = unresolvedThreads(pull);
  if (threads === null) {
    return undecided(threadWithoutComment(pull));
  }
  if (threads.length === 0) {
    return null;
  }
  const findings = threads.join(" ");
  const reason = `#${pull.number} is reviewed and has unresolved threads: ${findings}`;
  return decided("fix-pr-review", { ...state, findings }, reason);
}

function checkRule(state) {
  const { facts, pull } = state;
  const failed = failedChecks(facts.checks);
  if (failed.length === 0) {
    return null;
  }
  return decided("repair-check", state, `required checks failed at ${short(pull.headRefOid)}: ${failed.join(", ")}`);
}

// Rules 2 to 7 of assess.md, in order.
const PULL_RULES = [mergeRule, convergenceRule, wholeReadRule, reviewRule, threadRule, checkRule];

// `state` holds what was read, the path, and the root's one branch and open pull request.
export function pullRules(state) {
  const { pull, branch } = state;
  if (pull === null) {
    return decided("submit-draft-pr", state, `${branch.name} has no open pull request`);
  }
  for (const rule of PULL_RULES) {
    const verdict = rule(state);
    if (verdict) {
      return verdict;
    }
  }
  return decided("complete-pr", state, `#${pull.number} is reviewed and has no unresolved review thread`);
}

