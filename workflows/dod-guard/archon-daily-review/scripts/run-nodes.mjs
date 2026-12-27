// What a run shows in Archon's run listing: the binding that started it,
// whether it found nothing to do, and the issues it worked on.
import { positive } from "./decisions.mjs";

// ASSUMPTION: a queue fire that found nothing to do says so as state idle or
// busy in a top-level node's output, as every pbi queue's pick, collect or
// report does in Archon 0.14. A workflow that reports it another way counts
// as worked.
const IDLE = /"state":\s*"(?:idle|busy)"/u;
// The issue of every root a queue run took, as its report lists them.
// report prints indented, so whitespace may sit around each number.
const ROOTS = /"roots":\s*\[([\d,\s]*)\]/u;

export const bindingOf = (run) =>
  run.metadata?.resource_start?.bindingId ?? null;
export const topNodes = (run) =>
  (run.nodes ?? []).filter(({ nodeId }) => !String(nodeId).includes("."));
export const depth = (nodeId) => String(nodeId).split(".").length;
const shown = (node) => String(node?.outputPreview ?? "");
export const says = (run, pattern) =>
  topNodes(run).some((node) => pattern.test(shown(node)));

export function idleOf(run) {
  return run.status === "completed" && says(run, IDLE);
}

// A queue that takes roots in a loop shows its pick inside the loop, as
// "roots.pick".
// ASSUMPTION: Archon shows a loop's child with its last pass only, as the
// runs of 2026-12-03 showed it, so this pick is the root the run held last.
const loopPickOf = (run) =>
  (run.nodes ?? []).find(
    ({ nodeId }) => depth(nodeId) === 2 && String(nodeId).endsWith(".pick"),
  );

// The root a queue run's last pick took, or null when it took none. A run
// that failed on that root before its close recorded it names the root
// nowhere else: its loop shows no output, and report names only the roots
// their closes recorded.
function lastPickOf(run) {
  const pick = shown(loopPickOf(run));
  const issue = Number(/"issue":\s*(\d+)/u.exec(pick)?.[1]);
  return /"state":\s*"picked"/u.test(pick) && positive(issue) ? issue : null;
}

// Whether the run failed in its last pick, taking no root. Every root it took
// before had moved on, because a pass that fails after its pick leaves that
// pick showing the root it took, so none of its roots is left to resume.
export const failedAtPick = (run) => loopPickOf(run)?.state === "failed";

// The issue a run worked on: its input, the root a queue run's last pick
// took, or the first issue a top-level node reported (a queue's pick, or the
// last root a queue run took).
export function issueOf(run) {
  const input = Number(run.metadata?.inputs?.issue);
  if (positive(input)) return input;
  const picked = lastPickOf(run);
  if (picked) return picked;
  for (const node of topNodes(run)) {
    const found = Number(/"issue":\s*(\d+)/u.exec(shown(node))?.[1]);
    if (positive(found)) return found;
  }
  return null;
}

// A run holds no root when it failed before its first pick, or when it moved
// every root it took on and then failed at its next pick: nothing it holds is
// left to resume, whatever root its report names last.
export const holdsNoRoot = (run) => !issueOf(run) || failedAtPick(run);

// Every issue a run worked on: issueOf's, and each root a queue run that
// takes several roots lists in its report.
export function issuesOf(run) {
  const issues = new Set([issueOf(run)].filter(positive));
  for (const node of topNodes(run)) {
    const listed = ROOTS.exec(shown(node))?.[1] ?? "";
    for (const issue of listed.split(",").map(Number).filter(positive)) {
      issues.add(issue);
    }
  }
  return [...issues];
}
