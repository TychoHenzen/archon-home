// The pick's read of what changed since a saved snapshot (pick-queue.mjs fromSaved): the saved snapshot with
// the active issues that changed read again and applied, so a fire that finds nothing to do ends on it and
// reads the whole Project only for a change that could give its queue work (changes.mjs).
import { diffWatch } from "./changes.mjs";
import { reannotate } from "./closure-run.mjs";
import { inTime } from "./deadline.mjs";
import { readDetails } from "./details.mjs";
import { patchSnapshot } from "./patch.mjs";

// Why the pick reads the whole Project, in the run's log.
export const reads = (said) => process.stderr.write(`pick reads the whole Project: ${said.trim()}\n`);

// The changed issues' reads, or null when gh failed: that costs the fire a full read, and a deadline still
// stops it (deadline.mjs). `seams` are the tests': `details` stands in for details.mjs readDetails, and `gh`
// answers it.
function detailsOf({ repository, deadline = null }, seams, numbers) {
  inTime(deadline);
  try {
    return (seams.details ?? readDetails)(repository, numbers, seams.gh ? { gh: seams.gh } : {});
  } catch (error) {
    reads(error.message);
    return null;
  }
}

// The snapshot patched with `changed`, annotated again, and the closes its plan holds, or null when the fire
// reads the whole Project: a patch the snapshot cannot take, or closes the merge queue must apply. Every
// queue plans, as a whole read does, because the patched snapshot may be saved for the merge queue
// (pick-save.mjs).
function patchedWith(options, seams, { saved, changed, details }) {
  const { queue, repository, dir, apply = true, deadline = null } = options;
  const result = patchSnapshot(saved.snapshot, { repository, changed, details });
  if (result.whole) {
    reads(result.whole);
    return null;
  }
  const { read, pending } = (seams.annotate ?? reannotate)(result.snapshot, { dir, plan: true, deadline });
  if (queue === "merge" && apply && pending !== 0) {
    reads(`the changes leave ${pending} closes or Status repairs for the merge queue to apply`);
    return null;
  }
  return { snapshot: read, pending, reread: changed.length };
}

// The saved snapshot with the issues that changed since read again and applied (patch.mjs), as `{ snapshot,
// pending, reread }` with `reread` the number of issues read again, or null when the fire reads the whole
// Project instead. No issue changed leaves the saved snapshot itself. `fire` holds the `saved` entry, what
// the change query `looked` at, the clock `at`, and whether the entry is `aged`.
export function patchedSnapshot(options, seams, fire) {
  const { saved, looked, at, aged } = fire;
  const plan = diffWatch(saved.watch, looked.watch, { queue: options.queue, aged });
  if (plan.whole) {
    reads(plan.whole);
    return null;
  }
  if (plan.changed.length === 0) {
    return { snapshot: saved.snapshot, pending: saved.pending, reread: 0 };
  }
  const details = detailsOf(options, seams, plan.changed.map(({ number }) => number));
  return details && patchedWith(options, seams, { saved, changed: plan.changed, details });
}
