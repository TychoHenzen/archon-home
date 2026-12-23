// What the digest says of a binding that stopped starting runs, and of a run
// that has been pending or running far longer than such a run takes. A row
// built from the runs of the window cannot show either: the first has no run
// in the window and the second went live before it.
import { resolve } from "node:path";
import { STAGES } from "../../archon-pbi/scripts/dispatch-stages.mjs";
import { HOUR_MS } from "./run-entries.mjs";
import { bindingOf } from "./run-nodes.mjs";
import { taskNameOf } from "./scheduled-tasks.mjs";

// ASSUMPTION: a run that is pending or running over 8 hours is stuck. No run
// of the last three days (2026-12-20 to 2026-12-23) took over 312 minutes, so
// 8 hours is well past any run that is working. A paused run waits on the
// owner, so it is never stuck.
export const STUCK_MS = 8 * HOUR_MS;

// ASSUMPTION: a binding is stopped when its newest run is older than twice its
// interval and than 2 hours. Idle queues start once an hour (the dispatch
// plan's heartbeat), so a shorter bound would report a queue with no work.
export const QUIET_FLOOR_MS = 2 * HOUR_MS;

const hoursOf = (ms) => Math.round(ms / HOUR_MS);
const startedOf = (run) => Date.parse(run.started_at);
const sameFolder = (a, b) => resolve(String(a ?? "")).toLowerCase() === resolve(String(b ?? "")).toLowerCase();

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

// The bindings whose stage a dispatch run of the same checkout leaves out: its
// `stages` input lists others, so the run never starts these and no run of
// theirs is due.
function leftOut(bindings) {
  const out = new Set();
  for (const dispatch of bindings.filter(({ workflow, problem }) => workflow === "pbi-dispatch" && !problem)) {
    const listed = String(dispatch.inputs?.stages ?? "").split(/[\s,]+/u).filter(Boolean);
    if (listed.length === 0) continue;
    for (const { id, workflow, cwd } of bindings) {
      const stage = STAGES.find((candidate) => candidate.workflow === workflow);
      if (stage && sameFolder(cwd, dispatch.cwd) && !listed.includes(stage.name)) out.add(id);
    }
  }
  return out;
}

// `rows` with each binding's state (bindingStates) added to its row. A row of
// runs no binding started, and one of a binding Archon cannot start, has none.
export const withStates = (rows, states) =>
  rows.map((row) => {
    const state = states.find(({ binding }) => binding === row.binding);
    if (!state) return row;
    const { binding: _binding, workflow: _workflow, ...rest } = state;
    return { ...row, ...rest };
  });

// One state per binding that Archon can start: when it last started a run,
// whether it has stopped, for how many hours, and its Windows task.
// `runs` are every run read, from before the window too, and `tasks` the
// Archon tasks as readTasks gives them, or null when they could not be read.
// ASSUMPTION: a binding with no run among those read has stopped only when the
// reads reach back past its bound. A listing that stops sooner cannot tell a
// stopped daily binding from one whose last run is older than the listing.
export function bindingStates({ bindings, runs, now, tasks }) {
  const out = leftOut(bindings);
  const starts = runs.map(startedOf).filter(Number.isFinite);
  const reach = starts.length === 0 ? -Infinity : Math.min(...starts);
  return bindings
    .filter(({ problem }) => !problem)
    .map(({ id, workflow, intervalSeconds }) => {
      const own = runs.filter((run) => bindingOf(run) === id && Number.isFinite(startedOf(run)));
      const newest = own.reduce((best, run) => (best && startedOf(best) >= startedOf(run) ? best : run), null);
      const age = newest ? now - startedOf(newest) : null;
      const bound = Math.max(2 * (intervalSeconds ?? 0) * 1000, QUIET_FLOOR_MS);
      const timed = Boolean(intervalSeconds) && !out.has(id);
      const stopped = timed && (age === null ? reach <= now - bound : age > bound);
      return {
        binding: id,
        workflow,
        lastStartedAt: newest?.started_at ?? null,
        stopped,
        stoppedHours: stopped && age !== null ? hoursOf(age) : null,
        task: tasks?.find(({ name }) => name === taskNameOf(id)) ?? null,
      };
    });
}
