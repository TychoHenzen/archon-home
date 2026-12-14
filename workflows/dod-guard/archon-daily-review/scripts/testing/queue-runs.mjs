// Queue runs as Archon listed the failed queue runs of 2026-12-03, for the
// daily review's tests: the loop of roots shows no output once it failed,
// each node inside it keeps only its last pass, and report names only the
// roots whose close recorded them.
import { node, run } from "./runs.mjs";

// `queue` is a queue's short name, such as "merge", and the run's schedule
// is b-<queue> unless `binding` names another.
export const queueRun = ({ queue, binding = `b-${queue}`, ...rest }) =>
  run({ workflow: `pbi-${queue}-queue`, binding, ...rest });
const shows = (nodeId, output) =>
  node(nodeId, { outputPreview: JSON.stringify(output) });
export const failedNode = (nodeId, error) =>
  node(nodeId, { state: "failed", outputPreview: "", error });
export const preflight = () => shows("preflight", { repository: "o/r" });
export const report = ({ state, issue = null, reason, roots = [] }) =>
  shows("report", { state, issue, reason, roots });
const loopPick = ({ state, issue = null, reason = "Backlog" }) =>
  shows("roots.pick", { state, issue, reason });
// What a close of the loop of roots shows once it holds no root.
export const closed = (nodeId, reason) =>
  shows(nodeId, {
    discoveries: 0,
    parked: false,
    issue: null,
    reason,
    released: "",
    again: false,
    steps: [],
  });
const NO_ROOT = "the run took no root; its log says why";
export const nothingTaken = () => report({ state: "none", reason: NO_ROOT });
const movedOn = (roots) => {
  const issue = roots.at(-1);
  const reason = `#${issue} moved on`;
  return report({ state: "picked", issue, reason, roots });
};

// A completed run that found nothing more to do, after it moved on the
// issues in `roots`, if any.
export function idleRun({ queue, binding, at, roots = [] }) {
  const nothing = `no root waits for the ${queue} queue`;
  const idle = report({ state: "idle", reason: `idle: ${nothing}` });
  const nodes = [
    preflight(),
    closed("roots", `idle: ${nothing}`),
    roots.length > 0 ? movedOn(roots) : idle,
    loopPick({ state: "idle", reason: nothing }),
  ];
  return queueRun({ queue, binding, at, status: "completed", nodes });
}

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
