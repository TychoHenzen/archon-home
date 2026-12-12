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

// The queue workflow each worker run belongs to. A worker is live work of its
// queue, so a pick that finds one running is busy, as it is for a live tick.
export const WORKERS = {
  "pbi-refine-queue": "pbi-refine-work",
  "pbi-build-queue": "pbi-build-work",
  "pbi-merge-queue": "pbi-merge-work",
  "pbi-discovery-queue": "pbi-discovery-work",
};

export const workerOf = (workflow) => WORKERS[workflow] ?? null;

// Every workflow name that counts as a run of `workflow`'s queue: the tick and
// its worker.
export const queueNames = (workflow) => [workflow, workerOf(workflow)].filter(Boolean);

// Every reason a tick that gave up for its worktree gives starts this way, so
// daily-review can count the ticks it cost, as it does for a low API budget
// or low memory.
export const NO_WORKTREE = "This tick's worktree could not be built";

// The two errors Archon gives a run whose worktree it could not build and
// that a later tick can expect to build: a git that was slow (the timeout),
// and a submodule checkout that did not finish. Every other error, such as no
// disk space or a refused permission, still fails the run, because the owner
// has to act.
const SETUP_ERRORS = [/Timed out creating workspace/u, /Submodule initialization failed/u];

// Archon's own error text for a run that failed while its worktree was built,
// or "". The text arrives as Archon words it, "**Error:** ...", so the markup
// goes and only the first line stays.
export function setupError(text) {
  const whole = String(text ?? "");
  if (!SETUP_ERRORS.some((pattern) => pattern.test(whole))) {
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
