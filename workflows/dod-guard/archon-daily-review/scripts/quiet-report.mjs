// What collect adds to its digest about bindings that went quiet and runs that
// are stuck.
import { bindingOf } from "./run-nodes.mjs";
import { bindingStates, unseenBound } from "./run-quiet.mjs";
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

// The listing the states are read from: the window's `runs`, or, when a timed
// binding has no run in them or among the live ones, the listing back to the
// longest bound of such bindings, which `readSince(from)` gives. A daily
// binding whose last run is 30 hours old is in neither a 24 hour window nor a
// listing that stops at its start.
function listingOf({ bindings, runs, live, now, since, readSince }) {
  const bound = unseenBound(bindings, [...runs, ...live]);
  return bound > now - since ? readSince(now - bound) : runs;
}

// What collect adds: the bindings that started no run in the window (`silent`,
// which get a row), every binding's state, and the runs stuck live. `runs` are
// the window's runs, `recent` those that began in it and `live` the pending and
// running ones.
export function quietOf({ bindings, runs, recent, live, timing, tasks, repositoryOfRun }) {
  const { now } = timing;
  const listing = listingOf({ bindings, runs, live, ...timing });
  return {
    silent: bindings.filter(({ id, problem }) => !problem && !recent.some((run) => bindingOf(run) === id)),
    states: bindingStates({ bindings, runs: listing, live, now, tasks, repositoryOfRun }),
    stuck: stuckRuns(live, now, repositoryOfRun),
    tasksRead: tasks !== null,
  };
}
