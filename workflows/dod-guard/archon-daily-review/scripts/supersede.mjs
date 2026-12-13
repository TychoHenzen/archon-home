// Which later run replaces a failed run, so that nobody would resume the
// failed one. review.mjs gives that run as the failed run's stale reason.
import {
  bindingOf, failedAtPick, idleOf, issueOf, issuesOf, says,
} from "./run-nodes.mjs";

// ASSUMPTION: a queue run that picked a root and stopped because it was held
// (parked or blocked) reports "#<n> is held" as its reason. Such a run did no
// work on the root, so it supersedes no earlier run.
const HELD = /"reason":"#\d+ is held/u;

// Runs on the same line of work: the same workflow on the same issue of the
// same project, or the same binding (or workflow and project) when a run has
// no root. codebase_id is the run's Archon project, so two repositories'
// issues of one number are two lines, and so are two repositories' manual
// runs of one workflow. A queue run that took several roots is on each
// root's line.
const projectLine = (run) => `${run.workflow_name}|${run.codebase_id ?? ""}`;
const issueLine = (run, issue) => `${projectLine(run)}|${issue}`;
// A run holds no root when it failed before its first pick, or when it moved
// every root it took on and then failed at its next pick. Its line is its
// binding's, whatever root its report names last.
const holdsNoRoot = (run) => !issueOf(run) || failedAtPick(run);
const lineOf = (run) =>
  holdsNoRoot(run)
    ? (bindingOf(run) ?? projectLine(run))
    : issueLine(run, issueOf(run));
const didWork = (run) => run.status === "completed" && !idleOf(run);
// The lines a completed run did its work on: none for an idle fire, and none
// for the root a pick stopped on at once because it was held. A queue run
// that took several roots reports only its last one's reason, so a held
// reason is about that root (issueOf), and the roots it took before it
// still count.
const workedLines = (run) => {
  if (!didWork(run)) {
    return [];
  }
  const issues = issuesOf(run);
  const held = says(run, HELD);
  if (issues.length === 0) {
    return held ? [] : [lineOf(run)];
  }
  const stopped = held ? issueOf(run) : null;
  return issues
    .filter((issue) => issue !== stopped)
    .map((issue) => issueLine(run, issue));
};

// The first later run that replaces this one, or null. A failed run with one
// is not the run anyone would resume. A run on an issue is replaced only by a
// later run on its line that did its work. A run a binding started that holds
// no root failed before its pick, or at a pick after every root it took had
// moved on, so it holds no work, and the binding's next completed run
// repeated that pick: idle, busy, held or worked, it replaces the run.
export function supersededBy(run, runs) {
  const line = lineOf(run);
  const started = Date.parse(run.started_at);
  const binding = holdsNoRoot(run) ? bindingOf(run) : null;
  const replaces = binding
    ? (other) => other.status === "completed" && bindingOf(other) === binding
    : (other) => workedLines(other).includes(line);
  const later = runs
    .filter((other) => Date.parse(other.started_at) > started)
    .filter(replaces)
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  return later[0]?.id ?? null;
}
