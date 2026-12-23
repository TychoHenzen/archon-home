// What collect adds to its digest about bindings that went quiet and runs that
// are stuck.
import { bindingOf } from "./run-nodes.mjs";
import { bindingStates } from "./run-quiet.mjs";
import { stuckRuns } from "./run-stuck.mjs";

// `rows` with each binding's state (bindingStates) added to its row. A row of
// runs no binding started, and one of a binding Archon cannot start, has none.
export const withStates = (rows, states) =>
  rows.map((row) => {
    const state = states.find(({ binding }) => binding === row.binding);
    if (!state) return row;
    const { binding: _binding, workflow: _workflow, ...rest } = state;
    return { ...row, ...rest };
  });

// What collect adds: the bindings that started no run in the window (`silent`,
// which get a row), every binding's state, and the runs stuck live. `runs` are
// all the runs read, `recent` those of the window and `live` the pending and
// running ones.
export function quietOf({ bindings, runs, recent, live, now, tasks, repositoryOfRun }) {
  const states = bindingStates({ bindings, runs: [...runs, ...live], now, tasks });
  return {
    silent: bindings.filter(({ id, problem }) => !problem && !recent.some((run) => bindingOf(run) === id)),
    states,
    stuck: stuckRuns(live, now, repositoryOfRun),
    tasksRead: tasks !== null,
  };
}
