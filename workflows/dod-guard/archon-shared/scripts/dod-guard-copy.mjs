// The copy of dod-guard that only the pbi queues update (#74).
//
// Every pbi queue run starts by bringing this copy to dod-guard's master on
// GitHub and pinning itself to an export of that commit, which it reads for
// the rest of the run. So a dod-guard fix that merged reaches the next run
// with no manual pull, a run that is already going keeps the files it started
// with while a later run takes a newer master, and the owner's own checkout
// under mcp-servers is never read by a queue or touched at all. When the copy
// cannot be brought to master without losing work in it, or GitHub cannot be
// read, the run stops before any session and says why.
//
// The layout under the home folder (QUEUE_DOD_GUARD):
//   clone/                          a clone on master, moved only by fast-forward
//   commits/<sha12>/plugins/dod-guard   one export per master commit a run took
//   update.lock/                    held while one run updates the clone
//
// This module imports nothing that reads dod-guard, because it runs before the
// run has a pin: dod-guard.mjs reads the pin it writes.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runCli } from "./cli.mjs";

// ASSUMPTION: Archon's home is ~/.archon on this machine, as the other
// scripts that read it assume (prune.mjs, review.mjs). Its .gitignore keeps
// everything but the workflows out of git, so the copy stays out too.
export const QUEUE_DOD_GUARD = join(homedir(), ".archon", "dod-guard").replaceAll("\\", "/");
export const GITHUB_DOD_GUARD = "https://github.com/TychoHenzen/dod-guard.git";
// The file in a run's $ARTIFACTS_DIR that names what the run reads.
export const PIN_FILE = "dod-guard.json";
const PLUGIN = "plugins/dod-guard";
// ASSUMPTION: one update holds the lock for seconds (a fetch, a
// fast-forward, a 5 MB export) and the first clone for about a minute, so a
// lock older than ten minutes belongs to a run that died holding it, and a
// run that waited three minutes is better stopped than left to its node's
// five-minute timeout.
const LOCK_WAIT_MS = 3 * 60_000;
const LOCK_STALE_MS = 10 * 60_000;
// ASSUMPTION: no run reads its export for longer than two weeks. A run that
// a provider's weekly limit paused resumes within seven days, and Archon
// removes an ended run's folder after three.
export const EXPORT_KEEP_MS = 14 * 24 * 3_600_000;
const TEMP_KEEP_MS = 3_600_000;

export const placesOf = (home) => ({
  clone: `${home}/clone`,
  commits: `${home}/commits`,
  lock: `${home}/update.lock`,
});

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const firstLines = (text) => String(text).trim().split(/\r?\n/u).slice(0, 3).join(" ").slice(0, 300);

function git(args, { cwd, env } = {}) {
  const result = spawnSync("git", args, { cwd, env: env ? { ...process.env, ...env } : process.env, encoding: "utf8" });
  const err = result.error ? result.error.message : (result.stderr ?? "");
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: err.trim() };
}

function gitOut(args, cwd) {
  const result = git(args, { cwd });
  if (!result.ok) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${firstLines(result.err)}`);
  }
  return result.out;
}

// GitHub could not be read: the run stops rather than read an older dod-guard.
function unreadable(clone, reason) {
  return new Error(
    `dod-guard's master on GitHub could not be read, so this run stopped before any session ` +
      `rather than run on an older dod-guard. The queue copy at ${clone} is unchanged. git said: ${firstLines(reason)}`,
  );
}

// The copy holds work that moving it to master would lose, so the run leaves
// it as it is and stops, naming the one command that updates it.
function stuck(clone, behind, problems) {
  const where =
    behind > 0
      ? `is ${plural(behind, "commit")} behind dod-guard's master on GitHub`
      : "is not behind dod-guard's master on GitHub but does not match it";
  return new Error(
    `dod-guard's queue copy at ${clone} ${where}, ` +
      `and this run cannot bring it to that master without losing work: ${problems.join("; ")}. ` +
      "The run stopped before any session and changed nothing in the copy. " +
      `To update it, discarding that work, run: git -C "${clone}" checkout -f -B master origin/master`,
  );
}

// The queues' clone, made on the first run. It is cloned beside its place and
// renamed in, so a clone a timeout cut short never looks like a clone.
function ensureClone(clone, url) {
  if (existsSync(join(clone, ".git"))) {
    return;
  }
  if (existsSync(clone)) {
    throw new Error(
      `dod-guard's queue copy at ${clone} is not a git clone, so this run stopped before any session ` +
        `and left it as it is. Remove that folder and the next run clones dod-guard there again: rm -rf "${clone}"`,
    );
  }
  const temp = `${clone}.tmp-${process.pid}`;
  rmSync(temp, { recursive: true, force: true });
  const cloned = git(["clone", "--quiet", "--branch", "master", url, temp]);
  if (!cloned.ok) {
    rmSync(temp, { recursive: true, force: true });
    throw unreadable(clone, cloned.err);
  }
  renameSync(temp, clone);
}

// Where the clone stands against the master it just fetched.
export function copyState(clone) {
  const branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: clone });
  const count = (range) => Number(gitOut(["rev-list", "--count", range], clone));
  const changed = gitOut(["status", "--porcelain", "--untracked-files=no"], clone);
  return {
    branch: branch.ok ? branch.out : null,
    ahead: count("origin/master..HEAD"),
    behind: count("HEAD..origin/master"),
    changed: changed === "" ? 0 : changed.split(/\r?\n/u).length,
  };
}

// What keeps a fast-forward from bringing the copy to master safely.
export function problemsOf({ branch, ahead, changed }) {
  const problems = [];
  if (branch !== "master") {
    problems.push(branch ? `it is on branch ${branch}, not master` : "it is not on any branch");
  }
  if (ahead > 0) {
    problems.push(`it holds ${plural(ahead, "commit")} that GitHub's master does not have`);
  }
  if (changed > 0) {
    problems.push(`it has uncommitted changes to ${plural(changed, "file")}`);
  }
  return problems;
}

// Fetches master and fast-forwards the clone to it. Returns the commit, which
// is GitHub's master as this run found it.
export function bringToMaster(clone, url = GITHUB_DOD_GUARD) {
  ensureClone(clone, url);
  const fetched = git(["fetch", "--quiet", "origin", "+refs/heads/master:refs/remotes/origin/master"], { cwd: clone });
  if (!fetched.ok) {
    throw unreadable(clone, fetched.err);
  }
  const state = copyState(clone);
  const problems = problemsOf(state);
  if (problems.length > 0) {
    throw stuck(clone, state.behind, problems);
  }
  if (state.behind > 0) {
    const merged = git(["merge", "--ff-only", "--quiet", "origin/master"], { cwd: clone });
    if (!merged.ok) {
      throw stuck(clone, state.behind, [`git refused the fast-forward: ${firstLines(merged.err)}`]);
    }
  }
  return gitOut(["rev-parse", "HEAD"], clone);
}

// The plugin folder of `commit`, exported once under `commits` and shared by
// every run that starts on that commit. A temporary index keeps the clone's
// own index and checkout as they are. Returns the plugin root.
export function exportCommit({ clone, commits, commit }) {
  const name = commit.slice(0, 12);
  const root = `${commits}/${name}/${PLUGIN}`;
  if (existsSync(join(commits, name))) {
    return root;
  }
  const temp = join(commits, `.tmp-${name}-${process.pid}`);
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(join(temp, "tree"), { recursive: true });
  const env = { GIT_INDEX_FILE: join(temp, "index") };
  const out = git(["--work-tree", join(temp, "tree"), "checkout", commit, "--", PLUGIN], { cwd: clone, env });
  if (!out.ok) {
    rmSync(temp, { recursive: true, force: true });
    throw new Error(`exporting dod-guard ${commit} from ${clone} failed: ${firstLines(out.err)}`);
  }
  renameSync(join(temp, "tree"), join(commits, name));
  rmSync(temp, { recursive: true, force: true });
  return root;
}

// Removes the exports no run has started on for EXPORT_KEEP_MS, and the
// leftovers of exports a crash cut short. A run marks its export's folder as
// used when it starts (pinRun), so `keep`, the export this run took, stays.
export function pruneExports({ commits, keep, now = Date.now() }) {
  const removed = [];
  for (const entry of existsSync(commits) ? readdirSync(commits) : []) {
    if (entry === keep) {
      continue;
    }
    const path = join(commits, entry);
    const limit = entry.startsWith(".tmp-") ? TEMP_KEEP_MS : EXPORT_KEEP_MS;
    if (now - statSync(path).mtimeMs > limit) {
      rmSync(path, { recursive: true, force: true });
      removed.push(entry);
    }
  }
  return removed;
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// How long `lock` has been held, or 0 when the run that held it let go
// between this run's two looks.
function heldFor(lock, now) {
  try {
    return now() - statSync(lock).mtimeMs;
  } catch {
    return 0;
  }
}

// Runs `work` while this process holds `lock`, a folder, because git refuses
// two fetches or two fast-forwards in one clone at once, and the queues of
// every repository start on the same timer.
export function withLock(lock, work, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS, now = Date.now } = {}) {
  const deadline = now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") {
        throw error;
      }
    }
    const since = heldFor(lock, now);
    if (since > staleMs) {
      rmSync(lock, { recursive: true, force: true });
    } else if (now() > deadline) {
      throw new Error(
        `another queue run has held ${lock} for ${Math.round(since / 1000)} seconds while it updates dod-guard's queue copy, ` +
          "so this run stopped before any session; the next run tries again",
      );
    } else {
      pause(1000);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export function readPin(dir) {
  const file = join(dir, PIN_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

// Pins the run whose folder is `dir` to GitHub's master as it is now, and
// returns the pin: { commit, root, copy, at }. A run that already has a pin
// whose export is still there keeps it, so a preflight that Archon runs again
// in the same run does not move the run to a newer dod-guard.
export function pinRun({ dir, home = QUEUE_DOD_GUARD, url = GITHUB_DOD_GUARD, now = Date.now() }) {
  const held = readPin(dir);
  if (held && existsSync(held.root)) {
    return held;
  }
  const { clone, commits, lock } = placesOf(home);
  mkdirSync(commits, { recursive: true });
  const pin = withLock(lock, () => {
    const commit = bringToMaster(clone, url);
    const root = exportCommit({ clone, commits, commit });
    const name = commit.slice(0, 12);
    const at = new Date(now);
    utimesSync(join(commits, name), at, at);
    pruneExports({ commits, keep: name, now });
    return { commit, root, copy: clone, at: at.toISOString() };
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, PIN_FILE), `${JSON.stringify(pin, null, 2)}\n`);
  return pin;
}

// `pin --dir="$ARTIFACTS_DIR"`, the first command of every pbi queue's
// preflight. It prints nothing on stdout, because the preflight's own script
// prints the node's output after it. --home and --url are the tests' seams.
function pinCommand({ dir, home = QUEUE_DOD_GUARD, url = GITHUB_DOD_GUARD }) {
  if (!dir) {
    throw new Error("pin needs --dir, the run's $ARTIFACTS_DIR");
  }
  const { commit, root } = pinRun({ dir, home, url });
  process.stderr.write(`dod-guard: this run reads master at ${commit} from ${root}\n`);
  return "";
}

runCli({ url: import.meta.url, name: "dod-guard-copy.mjs", commands: { pin: pinCommand } });
