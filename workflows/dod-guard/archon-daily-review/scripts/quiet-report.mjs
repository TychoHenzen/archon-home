// What collect adds to its digest about bindings that went quiet and runs that
// are stuck.
import { bindingOf } from "./run-nodes.mjs";
import { bindingStates } from "./run-quiet.mjs";
import { stuckRuns } from "./run-stuck.mjs";

// What collect adds: the bindings that started no run in the window
// (`silent`, which get a row), every binding's state, and the runs stuck live. `runs` are all the runs read,
// `recent` those of the window and `live` the pending and running ones.
export function quietOf({ bindings, runs, recent, live, now, tasks, repositoryOfRun }) {
  const states = bindingStates({ bindings, runs: [...runs, ...live], now, tasks });
  return {
    silent: bindings.filter(({ id, problem }) => !problem && !recent.some((run) => bindingOf(run) === id)),
    states,
    stuck: stuckRuns(live, now, repositoryOfRun),
    tasksRead: tasks !== null,
  };
}
