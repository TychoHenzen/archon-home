// A queue tick that picked work starts the worker run that does it, and
// Archon builds that run's worktree (archon-shared/scripts/worker.mjs says why
// the worktree is not the tick's). Three things can go wrong while it does,
// and they end the tick, completed, instead of failing it:
//
//   Archon times out building the worktree ("Timed out creating workspace"),
//   fails its submodule checkout ("Submodule initialization failed"), or
//   loses the connection to GitHub (network.mjs).
//
// Archon fails such a run before its first node and leaves the half-built
// worktree on disk, locked, which nothing ever removes: git refuses to prune a
// locked worktree, and worktree-cleanup skips one. So the tick removes the
// worktree of the worker it started, and abandons that failed run, which would
// otherwise wait in the owner's attention queue with nothing to do. Every other failure to build, such as no
// disk space, fails the tick, because the owner has to act.
import { rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { archonJson, workflowRunAction } from "../../archon-shared/scripts/archon.mjs";
import { gaveUp, setupError } from "../../archon-shared/scripts/worker.mjs";
import { startRun } from "./ask.mjs";

// ASSUMPTION: 15 minutes cover Archon's own limits on building a worktree.
// The slowest failure on 2026-12-11 took 9.6 minutes (run f7e3d957), and the
// timeouts took 7. A worker still building after 15 is left to build: the
// next tick finds it live and picks nothing, and if it then fails, daily-review
// lists a failed worker run, as it lists any other.
export const CONFIRM_MS = 15 * 60_000;
const POLL_MS = 5_000;
const ENDED = new Set(["completed", "failed", "cancelled"]);

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The branch the worker's worktree is built on. It names the tick, so a
// worktree whose build failed, which Archon's run record gives no path for,
// can be found by it, and it follows Archon's own naming (archon/task-...).
export const workerBranch = (worker, tick) => `archon/task-${worker}-${String(tick).slice(0, 8)}`;

// Whether Archon has built the worker's worktree: it recorded the run's
// working path, or a node started. A run that is still building has neither;
// a run that failed while building has neither either.
export function setupDone(run) {
  return Boolean(run?.working_path) || (run?.nodes ?? []).some(({ state }) => state !== "pending");
}

const errorOf = (run) => String(run?.metadata?.error ?? run?.terminal_record?.error ?? "").trim();

// One run, as `archon workflow get <id> --json` shows it.
function runRecord(folder, id) {
  const result = spawnSync("archon", ["workflow", "get", id, "--json"], { cwd: folder, encoding: "utf8" });
  if (result.status !== 0 && !result.stdout.trim()) {
    throw new Error(`archon workflow get failed: ${result.stderr.trim()}`);
  }
  const parsed = JSON.parse(result.stdout);
  if (parsed?.ok === false) {
    throw new Error(`archon workflow get failed: ${parsed.error ?? "ok: false"}`);
  }
  return parsed;
}

// --- Removing what a failed build left ---

// The worktrees `git worktree list --porcelain` names: path, branch and
// whether the worktree is locked.
export function worktreesOf(porcelain) {
  return String(porcelain)
    .split(/\r?\n\r?\n/u)
    .map((block) => block.split(/\r?\n/u))
    .filter((lines) => lines[0]?.startsWith("worktree "))
    .map((lines) => ({
      path: lines[0].slice("worktree ".length).trim(),
      branch: lines.find((line) => line.startsWith("branch "))?.slice("branch ".length).trim() ?? "",
      locked: lines.some((line) => line === "locked" || line.startsWith("locked ")),
    }));
}

const countOf = (text) => String(text).split(/\r?\n/u).filter((line) => line.trim() !== "").length;

// Removes the worktree Archon half built on `branch`, and the branch, unless
// the branch holds a commit that no remote has. Nothing ran in it: the worker
// failed before its first node, and the branch was cut for it a moment before.
// So uncommitted files in it are Archon's own partial checkout, and an
// unfinished submodule checkout is why git would refuse to remove it. Returns
// what it did, in a sentence for the tick's reason. `git` and `remove` are
// the tests' seams.
export function discardWorktree({ repo, branch }, { git = runGit, remove = rmSync } = {}) {
  const ref = `refs/heads/${branch}`;
  const listed = git(repo, ["worktree", "list", "--porcelain"]);
  if (listed.status !== 0) {
    return `Its worktree was not looked for, because git could not list them: ${listed.stderr.trim()}`;
  }
  const entry = worktreesOf(listed.stdout).find((worktree) => worktree.branch === ref);
  const branchKnown = git(repo, ["rev-parse", "--verify", "--quiet", ref]).status === 0;
  if (!entry && !branchKnown) {
    return "No half-built worktree was left behind.";
  }
  const where = entry?.path ?? branch;
  if (branchKnown) {
    const unpushed = git(repo, ["rev-list", ref, "--not", "--remotes"]);
    if (unpushed.status !== 0) {
      return `The half-built worktree stays at ${where}, because git could not say whether its branch holds work: ${unpushed.stderr.trim()}`;
    }
    const count = countOf(unpushed.stdout);
    if (count > 0) {
      return `The half-built worktree stays at ${where}, because its branch has ${count} commit(s) on no remote.`;
    }
  }
  if (entry) {
    removeEntry({ repo, entry }, { git, remove });
  }
  if (branchKnown) {
    const dropped = git(repo, ["branch", "-D", branch]);
    if (dropped.status !== 0) {
      return `The half-built worktree ${where} was removed, but its branch ${branch} stays: ${dropped.stderr.trim()}`;
    }
  }
  return `The half-built worktree ${where} was removed.`;
}

// A locked worktree is neither pruned nor removed, so it is unlocked first.
// git refuses to remove one that holds submodules however often it is forced,
// and a build that failed at its submodules leaves them, so a refusal falls
// back to deleting the folder and pruning the entry.
function removeEntry({ repo, entry }, { git, remove }) {
  if (entry.locked) {
    git(repo, ["worktree", "unlock", entry.path]);
  }
  const removed = git(repo, ["worktree", "remove", "--force", "--force", entry.path]);
  if (removed.status === 0) {
    return;
  }
  remove(entry.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  const pruned = git(repo, ["worktree", "prune"]);
  if (pruned.status !== 0) {
    throw new Error(`git worktree prune failed after ${entry.path} was deleted: ${pruned.stderr.trim()}`);
  }
}

// --- Starting the worker ---

// Takes a worker that never started out of the owner's attention queue. A
// refusal costs only that card, so it goes to the run's log.
function abandonRun(folder, id) {
  const run = (command, args) => spawnSync(command, args, { cwd: folder, encoding: "utf8" });
  try {
    archonJson(run, workflowRunAction(run, "abandon", id, "--json"));
  } catch (error) {
    process.stderr.write(`the failed worker run ${id} was not abandoned: ${error.message}\n`);
  }
}

// The words ask.mjs's startRun puts before the error of a start Archon refused.
const REFUSED = /^archon would not start \S+: /u;

const DEPS = {
  start: startRun,
  get: runRecord,
  sleep: sleepSync,
  now: Date.now,
  discard: discardWorktree,
  abandon: abandonRun,
};

// Starts `worker` for `tick` in `folder` (the repository's own checkout, where
// the tick runs) with `inputs`, each a name=value string, and follows it until
// Archon has built its worktree. Returns
//   { outcome: "started", run }            the worker's worktree is built, or
//                                          still building at the deadline
//                                          (pending: true);
//   { outcome: "gave-up", run, error, reason }  Archon could not build it, in
//                                          one of the ways that give up a
//                                          tick; the half-built worktree is
//                                          removed. A start Archon refused in
//                                          such a way gives up too, with
//                                          run: null.
// and throws for any other failure to build. A worker that fails after its
// worktree was built is the worker's failure, which the worker run reports.
export function startWorker({ worker, tick, issue = null, inputs, folder, confirmMs = CONFIRM_MS }, deps = DEPS) {
  const branch = workerBranch(worker, tick);
  let run;
  try {
    run = deps.start(worker, inputs, folder, ["--branch", branch]);
  } catch (refusal) {
    return refused(refusal, issue);
  }
  return follow({ run, branch, folder, issue, confirmMs }, deps);
}

// Polls a started worker until Archon has built its worktree or the deadline.
function follow({ run, branch, folder, issue, confirmMs }, deps) {
  const deadline = deps.now() + confirmMs;
  for (;;) {
    const record = deps.get(folder, run);
    if (setupDone(record)) {
      return { outcome: "started", run };
    }
    if (ENDED.has(record.status)) {
      return built(record, { run, branch, folder, issue }, deps);
    }
    if (deps.now() >= deadline) {
      return { outcome: "started", run, pending: true };
    }
    deps.sleep(POLL_MS);
  }
}

// A start that `archon workflow run` refused. It gives up the tick when its
// error is one that a worker's failed worktree build gives up for, and it has
// no worker run to abandon and no worktree to remove. Any other refusal
// throws.
function refused(refusal, issue) {
  const error = setupError(String(refusal?.message ?? refusal).replace(REFUSED, ""));
  if (!error) {
    throw refusal;
  }
  return { outcome: "gave-up", run: null, error, reason: gaveUp(error, { issue }) };
}

// A worker that ended before its worktree was built.
function built(record, { run, branch, folder, issue }, deps) {
  const text = errorOf(record);
  if (record.status !== "failed") {
    return { outcome: "started", run };
  }
  const error = setupError(text);
  if (!error) {
    throw new Error(`worker run ${run} failed before its first node: ${text || "Archon gave no error"}`);
  }
  const cleaned = deps.discard({ repo: folder, branch });
  deps.abandon(folder, run);
  return { outcome: "gave-up", run, error, reason: gaveUp(error, { issue, cleaned }) };
}
