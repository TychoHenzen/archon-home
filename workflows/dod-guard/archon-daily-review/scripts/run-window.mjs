// The runs a window holds, read from Archon's run listing. The listing has no
// date filter, only a row count, and every read lists the newest runs again
// from the top, so a long window costs the rows of all its reads together.
import { processRunner } from "../../archon-pbi/scripts/discoveries.mjs";

const FIRST_READ = 400;
// ASSUMPTION: a day holds well under RUN_CEILING runs (515 on this machine,
// and 2852 in a 168-hour window, measured 2026-12-13), so every window collect
// accepts fits in the first read and one more.
const RUN_CEILING = 4000;
// The most rows all the reads of one window may list: the first read and one
// sized to the rest of a RUN_CEILING window. A window that needs more is cut.
// At 5 to 60 ms a row, by how busy the machine is, that is 22 seconds to 4.4
// minutes, inside collect's 10 minute timeout (daily-review.yaml).
const READ_BUDGET = FIRST_READ + RUN_CEILING;
// A read is sized to the rate of the one before, plus this share for a busier
// stretch earlier in the window, and always grows by at least GROWTH.
const ROOM = 1.2;
const GROWTH = 1.25;

// RUN_CEILING verbose runs print about 150 MB, past processRunner's usual
// 64 MiB, and a reply cut off at the buffer is not JSON.
export const listingRun = processRunner({ maxBuffer: 1024 * 1024 * 1024 });

// A listing shorter than its limit holds every run Archon has, and one whose
// oldest run began before `since` holds the whole window.
const holdsWindow = (runs, limit, since) =>
  runs.length < limit || Date.parse(runs.at(-1)?.started_at) < since;

// The size of the read after `runs`, or null when none may follow: the oldest
// run is undated, so neither its place in the window nor a rate can be told,
// or the ceiling or the budget is spent. The newest runs began over the time
// from their oldest to `now`, and the window is longer, so at that rate it
// holds `wanted` runs.
function nextLimit(runs, spent, { now, since }) {
  const oldest = Date.parse(runs.at(-1).started_at);
  if (Number.isNaN(oldest) || runs.length >= RUN_CEILING) return null;
  const span = Math.max(now - oldest, 1);
  const wanted = Math.ceil((runs.length * (now - since) * ROOM) / span);
  const next = Math.min(
    RUN_CEILING,
    Math.max(wanted, Math.ceil(runs.length * GROWTH)),
  );
  return spent + next <= READ_BUDGET ? next : null;
}

// The newest runs of a window, newest first, and whether they reach back to
// its start. `read(limit)` lists the newest `limit` runs.
export function runsOfWindow(read, window) {
  let limit = FIRST_READ;
  let spent = 0;
  let latest = [];
  for (;;) {
    let runs;
    try {
      runs = read(limit);
    } catch (error) {
      if (!error?.collectionDeadline) throw error;
      return { runs: latest, complete: false };
    }
    latest = runs;
    spent += runs.length;
    if (holdsWindow(runs, limit, window.since)) return { runs, complete: true };
    const next = nextLimit(runs, spent, window);
    if (next === null) return { runs, complete: false };
    limit = next;
  }
}
