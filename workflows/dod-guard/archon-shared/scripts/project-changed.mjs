// A Project that changed while a queue read it. Refinement moves items, the
// discovery queue files issues and merges close them, all in the same Project,
// so an item added or taken off during a read is expected and no fault.
//
// dod-guard's closure snapshot compares the items it read with the count the
// Project reports, and stops with "item list is incomplete: read N, Project
// reports M" when they differ (dod-guard #1067: no plan is ever built from a
// short or long list, and it rejected a retry inside the snapshot). So the
// queue that called it ends its tick, as it does for a short API budget
// (gh-budget.mjs) or a lost connection (network.mjs), and the next tick reads
// the Project again.

import { unlessShort } from "./gh-budget.mjs";

// Every reason a tick that gave up for this gives starts this way, so
// daily-review can count the ticks it cost.
export const PROJECT_CHANGED = "The Project changed while it was read";

const INCOMPLETE = /item list is incomplete: read (\d+), Project reports (\d+)/u;

export class ProjectChanged extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "ProjectChanged";
  }
}

export function isProjectChanged(error) {
  return error?.name === "ProjectChanged";
}

// The ProjectChanged to throw for a failed closure snapshot, or null when
// `error` is any other failure, such as a token without the Project scope or
// a 403 or 404, which still fail the run. `error` is the one execFileSync
// throws, which carries closure.mjs's one line on stderr.
export function changedWhileRead(error) {
  const counts = INCOMPLETE.exec(String(error?.stderr ?? ""));
  if (!counts) {
    return null;
  }
  const [, read, reported] = counts;
  const said = `the read found ${read} items and the Project reports ${reported}`;
  const reason =
    `${PROJECT_CHANGED} (${said}), so this tick takes nothing from it ` +
    "and the next tick reads the Project again";
  return new ProjectChanged(reason, { cause: error });
}

// Runs `work`, and gives back `deferred(reason)` instead of throwing when the
// Project changed during its read, as gh-budget.mjs's unlessShort does for a
// short budget.
export function unlessChanged(work, deferred) {
  try {
    return work();
  } catch (error) {
    if (isProjectChanged(error)) {
      return deferred(error.message);
    }
    throw error;
  }
}

// Runs `work`, and gives back `deferred(reason)` when the Project cannot be
// read this tick, for a short API budget or a change during the read. A step
// that gave up for the first and not for the second would fail the run.
export const unlessDeferred = (work, deferred) => unlessChanged(() => unlessShort(work, deferred), deferred);
