// What assess.md's rules read of a root's pull request: its checkpoint,
// declaration, unresolved threads and failed checks, and whether GitHub
// returned all of them. Pure, like the rules.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { selectHandoff } = await importDodGuard("lib", "handoff-comments.mjs");
const { readPreflightCheckpoint } = await importDodGuard("lib", "preflight-checkpoint.mjs");
const { markdownSection, markedLines } = await importDodGuard("lib", "acceptance-criteria.mjs");
export const { ORDINARY_DECLARATION } = await importDodGuard(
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
export function checkpointAtHead({ comments, login }, head) {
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
export function declaresOrdinary(pull) {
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
export function failedChecks(checks) {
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
    return `#${pull.number} has an incomplete review or review-thread read`;
  }
  if (checksCut(pull, checks)) {
    return `the required checks at #${pull.number}'s head could not be read whole`;
  }
  return "";
}

export const threadWithoutComment = (pull) => `#${pull.number} has an unresolved thread with no comment`;

