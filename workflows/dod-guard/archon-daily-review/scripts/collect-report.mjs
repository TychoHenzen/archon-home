// What collect says of a digest it has gathered, and what it tells the workflow.

export const windowOf = ({ since, now, hours }, { runs, complete }) => ({
  from: new Date(since).toISOString(),
  to: new Date(now).toISOString(),
  hours,
  complete,
  runsRead: runs.length,
});

// What collect says of a window whose start the reads did not reach.
const cutNote = ({ complete, runsRead }) =>
  complete ? "" : `; only the newest ${runsRead} runs were read`;

// What collect says of an open list it did not read whole.
const openCutNote = ({ complete, runsRead }) =>
  complete ? "" : `; only ${runsRead} of the failed runs nothing picked up were read`;

// The bindings that stopped and the runs that are stuck, which a quiet day
// still reports.
const quietCounts = (digest) => ({
  stopped: digest.workflows.filter((row) => row.stopped).length,
  stuck: (digest.stuck ?? []).length,
});

// What collect tells the workflow about a digest: whether a session should go
// on, and the counts its one-line reason reports.
export function collected(digest, preview = false) {
  const counts = {
    runs: digest.workflows.reduce((sum, row) => sum + row.runs, 0),
    failed: digest.failures.length,
    open: digest.open.length,
    parks: digest.parks.length,
  };
  const { stopped, stuck } = quietCounts(digest);
  const nothing = counts.runs + counts.open + counts.parks + stopped + stuck === 0;
  const quietNote = stopped + stuck === 0 ? "" : `, ${stopped} stopped bindings, ${stuck} stuck runs`;
  const reason =
    `${counts.runs} runs in the last ${digest.window.hours} hours ` +
    `(${counts.failed} failed), ${counts.open} failed runs nothing ` +
    `picked up, ${counts.parks} parked issues${quietNote}${cutNote(digest.window)}${openCutNote(digest.openRead)}`;
  const state = nothing ? "quiet" : preview ? "preview" : "ready";
  return { state, reason, ...counts };
}
