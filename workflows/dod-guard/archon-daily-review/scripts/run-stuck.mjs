// The runs that sit pending or running far longer than a run takes, however
// long ago they began: a run of the window would not show them.
import { HOUR_MS } from "./run-entries.mjs";
import { bindingOf } from "./run-nodes.mjs";

// ASSUMPTION: a run that is pending or running over 8 hours is stuck. No run
// of the last three days (2026-12-20 to 2026-12-23) took over 312 minutes, so
// 8 hours is well past any run that is working. A paused run waits on the
// owner, so it is never stuck.
export const STUCK_MS = 8 * HOUR_MS;

export const hoursOf = (ms) => Math.round(ms / HOUR_MS);
export const startedOf = (run) => Date.parse(run.started_at);

// The runs that are pending or running past STUCK_MS, oldest first. `live` is
// every pending or running run Archon lists, whenever it began.
export function stuckRuns(live, now, repositoryOfRun) {
  return live
    .filter((run) => ["pending", "running"].includes(run.status) && now - startedOf(run) > STUCK_MS)
    .sort((a, b) => startedOf(a) - startedOf(b))
    .map((run) => ({
      id: run.id,
      workflow: run.workflow_name,
      binding: bindingOf(run),
      status: run.status,
      project: repositoryOfRun(run),
      startedAt: run.started_at,
      ageHours: hoursOf(now - startedOf(run)),
    }));
}
