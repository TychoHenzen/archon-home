// What an idle fire that patched the saved snapshot leaves for the next one (pick-queue.mjs judged). Without
// it the saved entry stays as the last whole read left it, and every later fire reads the same changed issues
// again, and after two hours every active issue, until a fire reads the whole Project (#168).
import { classify } from "./queue.mjs";
import { diffWatch } from "./changes.mjs";
import { storeEntry } from "./unchanged.mjs";

const inProgress = (classified) =>
  classified.groups
    .filter(({ kind }) => kind === "in-progress")
    .map(({ rootIssueNumber }) => rootIssueNumber)
    .sort((left, right) => left - right);

// Whether the saved verdicts (a pull request's readiness per in-progress root) still cover the patched
// snapshot. ASSUMPTION: a verdict changes only with the open pull requests, which the change query's watch
// shows and a patch never takes (changes.mjs diffWatch), so the verdicts stand while the same roots are in
// progress.
function coversRoots({ repository, flow = "plan" }, { saved }, snapshot) {
  const roots = saved.verdicts.map(([root]) => root).sort((left, right) => left - right);
  return JSON.stringify(roots) === JSON.stringify(inProgress(classify(snapshot, { flow, repository })));
}

// Saves the patched snapshot with the fingerprint and watch the fire looked at, so the next fire compares
// against them and reads nothing of what this one read. It keeps the entry's `at` unless the fire read every
// active issue again because the entry was aged: otherwise the issues it did not read are no newer than before,
// and a sub-issue or blocker linked since must still be seen within two hours. A fire that read no issue
// saves nothing, because the next fire patches nothing either.
export function savePatched(options, fire, patched) {
  const { saved, looked, at, store, aged } = fire;
  // A build/merge-only patch can ignore Backlog membership changes. Saving
  // that watch would hide those changes from refine, which shares this cache.
  const incomplete = diffWatch(saved.watch, looked.watch, { queue: "refine" }).whole;
  if (incomplete || patched.reread === 0 || !coversRoots(options, fire, patched.snapshot)) {
    return;
  }
  const { fingerprint, watch } = looked;
  const { repository } = options;
  const { pending, snapshot } = patched;
  const { on, verdicts } = saved;
  const when = { at: aged ? new Date(at).toISOString() : saved.at, on };
  storeEntry(store, { repository, ...when, fingerprint, watch, pending, snapshot, verdicts });
}
