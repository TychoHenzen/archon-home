// What the digest says of a binding that stopped starting runs, and of a run
// that has been pending or running far longer than such a run takes. A row
// built from the runs of the window cannot show either: the first has no run
// in the window and the second went live before it.
import { HOUR_MS } from "./run-entries.mjs";
import { leftOut } from "./left-out.mjs";
import { bindingOf } from "./run-nodes.mjs";
import { hoursOf, startedOf } from "./run-stuck.mjs";
import { taskNameOf } from "./scheduled-tasks.mjs";
import { workerOf } from "../../archon-shared/scripts/worker.mjs";

// ASSUMPTION: a binding is stopped when its newest run is older than twice its
// interval and than 2 hours. Idle queues start once an hour (the dispatch
// plan's heartbeat), so a shorter bound would report a queue with no work.
export const QUIET_FLOOR_MS = 2 * HOUR_MS;

const newestOf = (runs, id) =>
  runs
    .filter((run) => bindingOf(run) === id && Number.isFinite(startedOf(run)))
    .reduce((best, run) => (best && startedOf(best) >= startedOf(run) ? best : run), null);

// How long a binding with a timer every `seconds` may go without a run.
const boundOf = (seconds) => Math.max(2 * seconds * 1000, QUIET_FLOOR_MS);

// Whether a binding with a timer every `seconds` has stopped, given the age of
// its newest run (null for none read). `reach` is the start of the oldest run
// of the listing, which holds every run back to it.
// ASSUMPTION: a binding with no run among those read has stopped only when the
// listing reaches back past its bound. A listing that stops sooner cannot tell
// a stopped daily binding from one whose last run is older than the listing.
function isStopped(seconds, age, { reach, now }) {
  const bound = boundOf(seconds);
  return age === null ? reach <= now - bound : age > bound;
}

const isTimed = ({ problem, intervalSeconds, id }, out) => !problem && Boolean(intervalSeconds) && !out.has(id);

// How far back a listing must reach to tell, for each binding with no run
// among `runs`, whether it has stopped: the longest bound of those bindings,
// or 0 when every timed binding has a run.
export function unseenBound(bindings, runs) {
  const out = leftOut(bindings);
  const unseen = bindings.filter((binding) => isTimed(binding, out) && !newestOf(runs, binding.id));
  return Math.max(0, ...unseen.map(({ intervalSeconds }) => boundOf(intervalSeconds)));
}

// The start of the oldest run of the listing, or -Infinity when it has none:
// with no run at all, every binding has none.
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
  const timed = isTimed({ intervalSeconds, id }, out);
  return { newest, age, stopped: timed && isStopped(intervalSeconds, age, { reach, now }) };
}

function activeWorkers({ workflow, repository }, live, repositoryOfRun) {
  const worker = workerOf(workflow);
  if (!worker || !repository) return [];
  return live
    .filter((run) => run.workflow_name === worker && ["pending", "running"].includes(run.status))
    .filter((run) => repositoryOfRun(run)?.toLowerCase() === repository.toLowerCase())
    .map(({ id, status, started_at }) => ({ id, status, startedAt: started_at }));
}

// One state per binding that Archon can start: when it last started a run,
// whether it has stopped, for how many hours, its active workers and Windows task.
// `runs` are the listing, newest first and back to its oldest run, and `live`
// the pending and running runs, whenever they began. A live run is a start for
// a binding's newest run but says nothing of how far the listing reaches.
// Unknown repository identity cannot establish that a queue is occupied.
export function bindingStates({ bindings, runs, live = [], now, tasks, repositoryOfRun = () => null }) {
  const read = { runs: [...runs, ...live], out: leftOut(bindings), reach: reachOf(runs), now };
  return bindings
    .filter(({ problem }) => !problem)
    .map((binding) => {
      const { newest, age, stopped } = quietness(binding, read);
      const workers = activeWorkers(binding, live, repositoryOfRun);
      return {
        binding: binding.id,
        workflow: binding.workflow,
        lastStartedAt: newest?.started_at ?? null,
        stopped: stopped && workers.length === 0,
        stoppedHours: stopped && workers.length === 0 && age !== null ? hoursOf(age) : null,
        activeWorkers: workers,
        task: taskOf(tasks, binding.id),
      };
    });
}
