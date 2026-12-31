// The failed runs nothing has picked up, as the digest lists them: each with
// its issue's state, whether anybody still needs it, and its worktree.
import { untilCollectionDeadline } from "./collection-budget.mjs";
import { REPOSITORY } from "./decisions.mjs";
import { itemState } from "./issues.mjs";
import { runEntry, staleOf, worktreeState } from "./run-entries.mjs";

// The most open runs collect reads, which collect's 10 minute timeout
// (daily-review.yaml) decides. An open run with an issue costs a GitHub lookup,
// 0.9 seconds on 2026-12-14. All 357 open runs took collect 81 seconds on
// 2026-12-17 (49 lookups); 400 runs with a lookup each would take 6 minutes.
const OPEN_LIMIT = 400;

// How long after its start collect still builds open entries, however long the
// reads before them took (the window's alone takes up to 4.4 minutes).
// ASSUMPTION: the minute left covers startup, the last lookup and the digest.
export const OPEN_UNTIL_MS = 9 * 60 * 1000;

function openEntry(r, { run, git, now, known, repositoryOfRun }) {
  const entry = runEntry(r, now, repositoryOfRun);
  const lookup = entry.issue && REPOSITORY.test(entry.project ?? "");
  const issueState = lookup ? itemState(run, entry.project, entry.issue) : null;
  return {
    ...entry,
    stale: staleOf(r, { ...known, issueState }),
    issueState,
    worktree: worktreeState(git, r.working_path),
  };
}

function openEntries(runs, context, inTime) {
  const entries = [];
  for (const r of runs) {
    if (!inTime()) break;
    const entry = untilCollectionDeadline(() => openEntry(r, context));
    if (entry === null) break;
    entries.push(entry);
  }
  return entries;
}

// The newest open runs, up to OPEN_LIMIT, as Archon listed them (`runs`) and as
// the digest lists them (`entries`), which stop once `inTime()` is false. A
// listing as long as its limit may have left runs out and cannot tell, so
// `read` says it is cut, as it does when time ran out before the last entry.
// `listing(limit)` lists the newest `limit` open runs; `context` is what an
// entry is built from.
export function readOpen(listing, context, inTime) {
  const runs = untilCollectionDeadline(() => listing(OPEN_LIMIT));
  if (runs === null) return { runs: [], entries: [], read: { complete: false, runsRead: 0 } };
  const entries = openEntries(runs, context, inTime);
  const complete = runs.length < OPEN_LIMIT && entries.length === runs.length;
  return { runs, entries, read: { complete, runsRead: entries.length } };
}
