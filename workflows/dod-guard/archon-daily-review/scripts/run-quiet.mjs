// What the digest says of a binding that stopped starting runs, and of a run
// that has been pending or running far longer than such a run takes. A row
// built from the runs of the window cannot show either: the first has no run
// in the window and the second went live before it.
import { resolve } from "node:path";
import { STAGES } from "../../archon-pbi/scripts/dispatch-stages.mjs";
import { HOUR_MS } from "./run-entries.mjs";
import { bindingOf } from "./run-nodes.mjs";
import { hoursOf, startedOf } from "./run-stuck.mjs";
import { taskNameOf } from "./scheduled-tasks.mjs";

// ASSUMPTION: a binding is stopped when its newest run is older than twice its
// interval and than 2 hours. Idle queues start once an hour (the dispatch
// plan's heartbeat), so a shorter bound would report a queue with no work.
export const QUIET_FLOOR_MS = 2 * HOUR_MS;

const sameFolder = (a, b) => resolve(String(a ?? "")).toLowerCase() === resolve(String(b ?? "")).toLowerCase();

const stagesOf = (dispatch) => String(dispatch.inputs?.stages ?? "").split(/[\s,]+/u).filter(Boolean);

// Whether a dispatch run of the same checkout, whose `stages` input is
// `listed`, never starts the stage of `binding`.
function leavesOut(dispatch, listed, { workflow, cwd }) {
  const stage = STAGES.find((candidate) => candidate.workflow === workflow);
  return Boolean(stage) && sameFolder(cwd, dispatch.cwd) && !listed.includes(stage.name);
}

// The ids of the bindings whose stage a dispatch run leaves out, so no run of
// theirs is due.
function leftOut(bindings) {
  const dispatches = bindings.filter(({ workflow, problem }) => workflow === "pbi-dispatch" && !problem);
  return new Set(
    dispatches.flatMap((dispatch) => {
      const listed = stagesOf(dispatch);
      const left = bindings.filter((binding) => listed.length > 0 && leavesOut(dispatch, listed, binding));
      return left.map(({ id }) => id);
    }),
  );
}

const newestOf = (runs, id) =>
  runs
    .filter((run) => bindingOf(run) === id && Number.isFinite(startedOf(run)))
    .reduce((best, run) => (best && startedOf(best) >= startedOf(run) ? best : run), null);

// Whether a binding with a timer every `seconds` has stopped, given the age of
// its newest run (null for none read). `reach` is the start of the oldest run
// read.
// ASSUMPTION: a binding with no run among those read has stopped only when the
// reads reach back past its bound. A listing that stops sooner cannot tell a
// stopped daily binding from one whose last run is older than the listing.
function isStopped(seconds, age, { reach, now }) {
  const bound = Math.max(2 * seconds * 1000, QUIET_FLOOR_MS);
  return age === null ? reach <= now - bound : age > bound;
}

// The start of the oldest run read, or -Infinity when none was: with no run
// at all, every binding has none.
function reachOf(runs) {
  const starts = runs.map(startedOf).filter(Number.isFinite);
  return starts.length === 0 ? -Infinity : Math.min(...starts);
}

const taskOf = (tasks, id) => tasks?.find(({ name }) => name === taskNameOf(id)) ?? null;

// A binding's newest run, its age (null for no run read) and whether it has
// stopped.
function quietness({ id, intervalSeconds }, { runs, out, reach, now }) {
  const newest = newestOf(runs, id);
  const age = newest ? now - startedOf(newest) : null;
  const timed = Boolean(intervalSeconds) && !out.has(id);
  return { newest, age, stopped: timed && isStopped(intervalSeconds, age, { reach, now }) };
}

// One state per binding that Archon can start: when it last started a run,
// whether it has stopped, for how many hours, and its Windows task.
// `runs` are every run read, from before the window too, and `tasks` the
// Archon tasks as readTasks gives them, or null when they could not be read.
export function bindingStates({ bindings, runs, now, tasks }) {
  const read = { runs, out: leftOut(bindings), reach: reachOf(runs), now };
  return bindings
    .filter(({ problem }) => !problem)
    .map((binding) => {
      const { newest, age, stopped } = quietness(binding, read);
      return {
        binding: binding.id,
        workflow: binding.workflow,
        lastStartedAt: newest?.started_at ?? null,
        stopped,
        stoppedHours: stopped && age !== null ? hoursOf(age) : null,
        task: taskOf(tasks, binding.id),
      };
    });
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
