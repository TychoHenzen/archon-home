// The worker run behind each pbi queue tick.
//
// A queue run used to get a worktree from Archon before any node started, so
// every tick paid for a full checkout, the Assets submodule included, even
// the 75 to 87 percent of ticks that found nothing to do. And a worktree that
// could not be built failed the run before its first node and left a locked,
// half-built folder behind: 13 runs on 2026-12-11 (archon-home #132).
//
// Now the queue workflow itself runs in place with no worktree (`worktree:
// enabled: false`): preflight, pick and the sweep only read GitHub. Once the
// pick finds work, the tick starts a worker run, which is the old queue run
// from its steps on, and Archon builds that run's worktree. A tick whose
// worker's worktree cannot be built ends completed (work.mjs).
//
// The tick's binding must ask isolation "default": Archon 0.19.0 refuses to
// start a binding whose isolation is "worktree" for a workflow that sets
// `worktree: enabled: false` ("Workflow '<name>' requires in-place
// execution."), so the workflow's own setting does not outrank the binding's.
// Run on 2026-12-14 on a probe workflow: isolation "default" ran in the
// repository's own checkout and added no worktree entry, and isolation
// "worktree" ran nothing. daily-review reads each binding for it
// (refusedIsolation).

import { cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { READS_FILE } from "./gh-tally.mjs";
import { isNetworkFailure } from "./network.mjs";

// The queue workflow each worker run belongs to. A worker is live work of its
// queue, so a pick that finds one running is busy, as it is for a live tick.
export const WORKERS = {
  "pbi-refine-queue": "pbi-refine-work",
  "pbi-build-queue": "pbi-build-work",
  "pbi-merge-queue": "pbi-merge-work",
  "pbi-discovery-queue": "pbi-discovery-work",
  "pbi-follow-up-queue": "pbi-follow-up-work",
};

export const workerOf = (workflow) => WORKERS[workflow] ?? null;

// The queue workflows that run in place with no worktree of their own: every
// tick, the upkeep queue, which has no worker, and the dispatch run.
export const IN_PLACE = [...Object.keys(WORKERS), "pbi-upkeep-queue", "pbi-dispatch"];

// Why Archon refuses to start a binding that asks `isolation` for `workflow`,
// or "" when it starts. A workflow that runs in place needs isolation other
// than "worktree".
export function refusedIsolation(workflow, isolation) {
  if (!IN_PLACE.includes(workflow) || isolation !== "worktree") {
    return "";
  }
  const refusal = `Workflow '${workflow}' requires in-place execution`;
  return (
    `Archon refuses every fire of this binding ("${refusal}"): ` +
    `${workflow} runs in place, so its binding's isolation must be ` +
    `"default", not "worktree"`
  );
}

// Whether `workflow` is the name of a queue's worker run.
export const isWorker = (workflow) => Object.values(WORKERS).includes(workflow);

// Every workflow name that counts as a run of `workflow`'s queue: the tick and
// its worker.
export const queueNames = (workflow) => [workflow, workerOf(workflow)].filter(Boolean);

// Every reason a tick that gave up for its worktree gives starts this way, so
// daily-review can count the ticks it cost, as it does for a low API budget
// or low memory.
export const NO_WORKTREE = "This tick's worktree could not be built";

// The errors Archon gives a run whose worktree it could not build and that a
// later tick can expect to build: a git that was slow (the timeout), a
// submodule checkout that did not finish, a base-branch fetch that ended with
// no word from git, and a lost connection (network.mjs). Every other error, such as no
// disk space or a refused permission, still fails the run, because the owner
// has to act.
const SETUP_ERRORS = [/Timed out creating workspace/u, /Submodule initialization failed/u];

// Archon's error when it could not fetch the base branch a run's definitions
// come from, and git said nothing: the text ends with the fetch command's
// refspec. ASSUMPTION: an error with no git output and no exit code means a
// time limit stopped git, as the five failed runs of 2026-12-20 did, so a
// later tick can expect the fetch to work. Git's own words after the command,
// such as a missing repository or a failed login, make it another error, which
// still fails the run unless they name a lost connection (network.mjs).
const SILENT_FETCH =
  /the base branch this run's definitions come from: Command failed: git\b[^\n]*\bfetch\s+\S+\s+\+?\S+:\S+\s*$/u;

const givesUp = (text) =>
  SETUP_ERRORS.some((pattern) => pattern.test(text)) || SILENT_FETCH.test(text) || isNetworkFailure(text);

// Archon's own error text for a run that failed while its worktree was built,
// or "". The text arrives as Archon words it, "**Error:** ...", so the markup
// goes and only the first line stays.
export function setupError(text) {
  const whole = String(text ?? "");
  if (!givesUp(whole)) {
    return "";
  }
  return whole.replace(/\*\*Error:\*\*/gu, "").split(/\r?\n/u)[0].trim();
}

// The reason a tick gives for ending without its worker's work. `issue` is
// the root it chose, which it left as it was; `cleaned` says what became of
// the half-built worktree.
export function gaveUp(error, { issue = null, cleaned = "" } = {}) {
  const chose = issue ? `; #${issue}, the root it chose, stays as it was` : "";
  const gone = cleaned ? `. ${cleaned}` : "";
  return `${NO_WORKTREE} (${error}), so it gave up and the next tick chooses again${chose}${gone}`;
}

// What a worker's first node copies of its tick's run folder: all of it but
// the tick's own github-reads.jsonl. The daily review sums each run's reads
// file (gh-tally.mjs), the tick's under the tick and the worker's under the
// worker, so a copied file would count the tick's requests, about 200 for a
// full Project read, a second time under its worker. A file the worker already
// wrote stays (force: false).
export function copyTickFolder(from, to) {
  const tick = resolve(from);
  const reads = join(tick, READS_FILE);
  cpSync(tick, to, { recursive: true, force: false, filter: (path) => resolve(path) !== reads });
}
