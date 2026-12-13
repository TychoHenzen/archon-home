// Which later run replaces a failed run, so that nobody would resume the
// failed one. run-entries.mjs gives that run as the failed run's stale reason.
import { bindingOf, idleOf, issueOf, issuesOf, says } from "./run-nodes.mjs";

// ASSUMPTION: a queue run that picked a root and stopped because it was held
// (parked or blocked) reports "#<n> is held" as its reason. Such a run did no
// work on the root, so it supersedes no earlier run.
const HELD = /"reason":"#\d+ is held/u;

// Runs on the same line of work: the same workflow on the same issue of the
// same project, or the same binding (or workflow) when a run has no issue.
// codebase_id is the run's Archon project, so two repositories' issues of one
// number are two lines. A queue run that took several roots is on each
// root's line.
const issueLine = (run, issue) =>
  `${run.workflow_name}|${run.codebase_id ?? ""}|${issue}`;
const lineOf = (run) => {
  const issue = issueOf(run);
  return issue ? issueLine(run, issue) : (bindingOf(run) ?? run.workflow_name);
};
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
// no issue failed before its pick, so it holds no work, and the binding's
// next completed run repeated that pick: idle, busy, held or worked, it
// replaces the run.
export function supersededBy(run, runs) {
  const line = lineOf(run);
  const started = Date.parse(run.started_at);
  const binding = issueOf(run) ? null : bindingOf(run);
  const replaces = binding
    ? (other) => other.status === "completed" && bindingOf(other) === binding
    : (other) => workedLines(other).includes(line);
  const later = runs
    .filter((other) => Date.parse(other.started_at) > started)
    .filter(replaces)
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  return later[0]?.id ?? null;
}
