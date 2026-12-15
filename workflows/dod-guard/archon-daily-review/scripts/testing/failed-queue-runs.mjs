// Queue runs that failed after they took a root, as Archon listed the failed
// queue runs of 2026-12-03, for the daily review's tests.
import {
  failedNode, loopPick, movedOn, nothingTaken, preflight, queueRun,
} from "./queue-runs.mjs";

// A run that moved on the issues in `roots`, then failed while it picked its
// next root: its report names the last of them as picked, and the loop's pick
// shows the failure of that second pick, not a root. Every root it took had
// moved on, so nothing it holds is left unfinished.
export function failedAtPick({ queue, binding, at, roots }) {
  const pass = roots.length + 1;
  const nodes = [
    preflight(),
    failedNode(
      "roots",
      `Loop-group node 'roots' failed at iteration ${pass}: 'pick'`,
    ),
    movedOn(roots),
    failedNode(
      "roots.pick",
      "Bash node 'pick' failed [exit 2]: pbi.mjs: " +
        "archon workflow status failed:",
    ),
  ];
  return queueRun({ queue, binding, at, status: "failed", nodes });
}

// A run that picked `issue` after it moved on the issues in `earlier`, then
// failed on it in `stage`, and whose close then failed too, so no top-level
// node names the issue.
export function failedOnRoot({
  queue, binding, at, issue, stage, earlier = [],
}) {
  const pass = earlier.length + 1;
  const nodes = [
    preflight(),
    failedNode(
      "roots",
      `Loop-group node 'roots' failed at iteration ${pass}: 'steps'`,
    ),
    earlier.length > 0 ? movedOn(earlier) : nothingTaken(),
    loopPick({ state: "picked", issue }),
    failedNode(
      "roots.steps",
      `Loop-group node 'steps' failed at iteration 1: '${stage}'`,
    ),
    failedNode(
      `roots.steps.${stage}`,
      `Node '${stage}' failed: provider reported transient: ` +
        "API Error: Can't reach the API server",
    ),
    failedNode(
      "roots.close",
      "Bash node 'close' failed [exit 2]: closure snapshot failed: " +
        "closure snapshot read failed",
    ),
  ];
  return queueRun({ queue, binding, at, status: "failed", nodes });
}
