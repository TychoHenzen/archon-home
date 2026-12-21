// assess.md's rules applied to what was read from GitHub: which stage runs next
// on an In Progress root. decide() is pure, so the tests drive it offline.

import { specBuild } from "./route.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { classify } = await importDodGuard("skills", "next-ticket", "scripts", "resume-state-classify.mjs");
const { selectHandoff } = await importDodGuard("lib", "handoff-comments.mjs");
const { readPreflightCheckpoint } = await importDodGuard("lib", "preflight-checkpoint.mjs");
const { existingReview } = await importDodGuard("skills", "review-pr", "scripts", "lib", "posted-review.mjs");
const { markdownSection, markedLines } = await importDodGuard("lib", "acceptance-criteria.mjs");
const { ORDINARY_DECLARATION, structuredMarkers } = await importDodGuard(
  "skills",
  "complete-pr",
  "scripts",
  "lib",
  "ordinary-evidence.mjs",
);

// The owners assess.md chooses among; a reroute naming any other goes to the session.
const OWNERS = new Set([
  "next-ticket",
  "conflict-triage",
  "submit-draft-pr",
  "review-pr",
  "fix-pr-review",
  "repair-check",
  "complete-pr",
]);

// The owners that work on an open pull request.
const NEEDS_PULL = new Set(["conflict-triage", "review-pr", "fix-pr-review", "repair-check", "complete-pr"]);

// A check run's conclusions that mean it failed. A cancelled required check
// blocks the merge as a failed one does.
const FAILED_RUN = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const FAILED_STATUS = new Set(["FAILURE", "ERROR"]);
const short = (sha) => String(sha).slice(0, 7);

function decided(owner, { pull, branch, findings = "" }, reason) {
  return {
    by: "script",
    owner,
    pull_request: pull?.number ?? 0,
    branch: branch?.name ?? "",
    finding_ids: findings,
    reason,
  };
}

export function undecided(reason) {
  return { by: "session", owner: "blocked", pull_request: 0, branch: "", finding_ids: "", reason };
}

// assess.md: a spec build (`tdd` or `plain`) is the ordinary path, since the
// route gives it only to a root with no structured record or comment; a
// `plan` build is the structured path when the issue carries a structured
// record, step plan or handoff. A plan build with none of them is a ticket
// from before the paths split, which the rules do not settle.
function pathOf({ issue, build, body, comments }) {
  if (specBuild(build)) {
    return "ordinary";
  }
  const markers = structuredMarkers({ issueNumber: issue, issue: { body }, comments });
  return markers.length > 0 ? "structured" : null;
}

// Rule 1 on the structured path: the newest handoff by the login names the tip.
function handoffNamesTip({ comments, login }, tip) {
  return classify({ comments, login, tip, tipDate: "", ahead: 0 }).state === "live-handoff";
}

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
function unresolvedThreads(pull) {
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

// What the read cannot settle, checked before any rule: the rules name one
// branch and one pull request at one head.
function unreadable(facts, pull) {
  const { issue, branches, pulls } = facts;
  if (branches.length > 1) {
    return `#${issue} has several codex/${issue}- branches: ${branches.map(({ name }) => name).join(", ")}`;
  }
  if (pulls.length > 1) {
    return `${branches[0].name} has several open pull requests: ${pulls.map(({ number }) => `#${number}`).join(", ")}`;
  }
  if (pull === null) {
    return "";
  }
  if (pull.headRefOid !== branches[0].sha) {
    return `#${pull.number}'s head ${short(pull.headRefOid)} is not the branch head ${short(branches[0].sha)}`;
  }
  return "";
}

// The review, threads and checks a rule reads, when GitHub returned less than
// all of them.
function partly(pull, checks) {
  if (pull.reviews.pageInfo.hasNextPage || pull.reviewThreads.pageInfo.hasNextPage) {
    return `#${pull.number} has more than 100 reviews or review threads`;
  }
  if (checks === null || checks.oid !== pull.headRefOid || checks.contexts.pageInfo.hasNextPage) {
    return `the required checks at #${pull.number}'s head could not be read whole`;
  }
  return "";
}

// The reroute's chosen stage wins over the rules ("Direction" in
// stage-rules.md); the read only fills in what that stage works on. A stage
// whose branch or pull request is gone goes to the session, which can say so.
// The direction note itself reaches the chosen stage's own session, so a note
// that narrows the findings still narrows them there.
function followReroute(facts, pull, branch) {
  const { chose } = facts;
  if (!OWNERS.has(chose)) {
    return undecided(`the workflow chose ${chose}, which is not an In Progress stage`);
  }
  if (NEEDS_PULL.has(chose) && pull === null) {
    return undecided(`the workflow chose ${chose}, but #${facts.issue} has no open pull request`);
  }
  if (chose === "submit-draft-pr" && branch === null) {
    return undecided(`the workflow chose ${chose}, but #${facts.issue} has no branch`);
  }
  const missing = chose === "fix-pr-review" ? partly(pull, facts.checks) : "";
  if (missing) {
    return undecided(missing);
  }
  const findings = chose === "fix-pr-review" ? unresolvedThreads(pull) : [];
  if (findings === null) {
    return undecided(`#${pull.number} has an unresolved thread with no comment`);
  }
  return decided(chose, { pull, branch, findings: findings.join(" ") }, `the workflow chose ${chose} for this step`);
}

// Rules 2 to 7 of assess.md, for a root with one branch, on its path.
function pullRules(facts, path, pull, branch) {
  const at = { pull, branch };
  if (pull !== null && pull.mergeable === "CONFLICTING") {
    return decided("conflict-triage", at, `#${pull.number} conflicts with its base`);
  }
  if (pull !== null && pull.mergeable !== "MERGEABLE") {
    return undecided(`GitHub reports #${pull.number}'s mergeability as ${pull.mergeable}`);
  }
  if (pull === null) {
    return decided("submit-draft-pr", at, `${branch.name} has no open pull request`);
  }
  if (path === "structured") {
    const converged = checkpointAtHead(facts, pull.headRefOid);
    if (typeof converged === "string") {
      return undecided(`#${facts.issue}'s handoff could not be read: ${converged}`);
    }
    if (!converged) {
      return decided("submit-draft-pr", at, `the handoff has no preflight checkpoint at ${short(pull.headRefOid)}`);
    }
  } else if (!declaresOrdinary(pull)) {
    return decided("submit-draft-pr", at, `#${pull.number}'s Convergence lacks "${ORDINARY_DECLARATION}"`);
  }
  const missing = partly(pull, facts.checks);
  if (missing) {
    return undecided(missing);
  }
  const reviews = pull.reviews.nodes.map((review) => ({ id: review.databaseId, body: review.body }));
  if (!existingReview(reviews).found) {
    return decided("review-pr", at, `#${pull.number} converged at ${short(pull.headRefOid)} and has no review-pr review`);
  }
  const threads = unresolvedThreads(pull);
  if (threads === null) {
    return undecided(`#${pull.number} has an unresolved thread with no comment`);
  }
  if (threads.length > 0) {
    const ids = threads.join(" ");
    return decided("fix-pr-review", { ...at, findings: ids }, `#${pull.number} is reviewed and has unresolved threads: ${ids}`);
  }
  const failed = failedChecks(facts.checks);
  if (failed.length > 0) {
    return decided("repair-check", at, `required checks failed at ${short(pull.headRefOid)}: ${failed.join(", ")}`);
  }
  return decided("complete-pr", at, `#${pull.number} is reviewed and has no unresolved review thread`);
}

// assess.md's rules on what read() returned.
export function decide(facts) {
  const { issue, branches, pulls } = facts;
  const pull = pulls.length === 1 ? pulls[0] : null;
  const problem = unreadable(facts, pull);
  if (problem) {
    return undecided(problem);
  }
  const branch = branches[0] ?? null;
  if (facts.chose) {
    return followReroute(facts, pull, branch);
  }
  if (branch === null) {
    return decided("next-ticket", {}, `#${issue} has no codex/${issue}- branch`);
  }
  const path = pathOf(facts);
  if (path === null) {
    return undecided(`#${issue} takes the plan build but carries no step plan, handoff or structured record`);
  }
  if (path === "structured" && !handoffNamesTip(facts, branch.sha)) {
    return decided("next-ticket", { pull, branch }, `no pushed handoff names ${branch.name}'s head ${short(branch.sha)}`);
  }
  return pullRules(facts, path, pull, branch);
}
