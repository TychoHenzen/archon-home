// Removes the global git safe.directory entries Archon leaves behind for run
// worktrees that no longer exist.
//
// On Windows, Archon 0.16 adds every new run worktree to the global
// safe.directory list before `git worktree add`. It skips that only when the
// folder's owner matches process.geteuid(), which Windows does not have, so
// it always writes, and nothing removes the entry when the worktree goes.
// ~/.gitconfig gains one entry per worktree for good, and Archon rewrites the
// whole file for each one. A git that reads the file while it is being
// rewritten fails with "unable to access ... Permission denied", which once
// stopped a cleanup run.
//
// This takes every entry naming a folder under
// <workspaces>/<owner>/<project>/worktrees/ that no longer exists and removes
// them with `git config --global --unset-all safe.directory <pattern>`. Every
// git config write rewrites the whole file, so removing one entry per call
// would cause the very collisions this is here to end. The pattern names each
// stale entry exactly, folded into a prefix tree so that over a thousand fit
// in one command line; only a backlog too long for one line takes more than
// one write. An entry whose folder exists stays, and so does every entry
// outside Archon's worktrees, such as a project's `source` junction.
import { existsSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import process from "node:process";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { REPORTS, runGit, saveReport } from "./cleanup.mjs";
import { WORKSPACES } from "./prune.mjs";
import { failureSentence } from "./failures.mjs";

// Windows refuses a command line past 32,767 characters, and git's own
// arguments and the quoting need some of it.
export const MAX_PATTERN = 24_000;
export const ATTEMPTS = 5;
const RETRY_MS = 1000;
// What git prints when another git, such as Archon adding an entry, holds or
// is swapping in the file: it cannot take .gitconfig.lock, or cannot open
// .gitconfig while the new copy replaces it.
const BUSY = /could not lock config file|unable to access|permission denied/iu;
// `git config --unset-all` exits 5 when no entry matched.
const NOTHING_MATCHED = 5;

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Runs one git config call, again after a pause while the file is busy.
function configCall(git, args, { sleep = sleepSync } = {}) {
  let result;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    result = git(process.cwd(), ["config", "--global", ...args]);
    if (result.status === 0 || !BUSY.test(result.stderr)) return result;
    if (attempt < ATTEMPTS) sleep(RETRY_MS);
  }
  return result;
}

// Every global safe.directory value, in file order. Git exits 1 with nothing
// on stderr when there is none.
export function readSafeDirectories(git = runGit, options = {}) {
  const result = configCall(git, ["-z", "--get-all", "safe.directory"], options);
  if (result.status === 1 && result.stderr.trim() === "") return [];
  if (result.status !== 0) {
    throw new Error(`git config --get-all safe.directory failed: ${result.stderr.trim()}`);
  }
  return result.stdout === "" ? [] : result.stdout.split("\0").slice(0, -1);
}

// Whether `entry` names a folder inside one of Archon's run worktree folders,
// <workspaces>/<owner>/<project>/worktrees/<branch...>. Either slash counts,
// and on Windows case does not.
export function isRunWorktree(workspaces, entry) {
  if (!isAbsolute(entry)) return false;
  // On another drive, or a share, relative() gives back an absolute path.
  const rel = relative(workspaces, entry);
  if (isAbsolute(rel)) return false;
  const parts = rel.split(/[\\/]/u);
  const folder = process.platform === "win32" ? parts[2]?.toLowerCase() : parts[2];
  return (
    parts.length >= 4 &&
    folder === "worktrees" &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
}

// ASSUMPTION: an entry whose folder is missing belongs to a removed worktree.
// Archon writes the entry before `git worktree add` makes the folder, so in
// that short gap a new worktree's entry goes too. That loses nothing: git
// already trusts a folder the current user owns, as Archon's run worktrees
// are, and `git -c safe.directory= -C <worktree> rev-parse` succeeds in one.
export function sortEntries(entries, workspaces, exists = existsSync) {
  const sorted = { stale: [], live: [], other: [] };
  for (const entry of entries) {
    if (!isRunWorktree(workspaces, entry)) sorted.other.push(entry);
    else if (exists(entry)) sorted.live.push(entry);
    else sorted.stale.push(entry);
  }
  return sorted;
}

const ERE_SPECIAL = /[\\.[\]{}()*+?^$|]/u;
const escapeChar = (char) => (ERE_SPECIAL.test(char) ? `\\${char}` : char);

// One POSIX extended regex that matches exactly the given values and nothing
// else, with their shared beginnings written once. Git matches a value
// pattern against the raw value, case and slashes as they are.
export function patternFor(values) {
  if (values.length === 0 || values.includes("")) {
    // An empty pattern part would match an empty safe.directory value, which
    // git reads as "forget the entries before this one".
    throw new Error("patternFor needs values, none of them empty");
  }
  const root = { next: new Map(), end: false };
  for (const value of values) {
    let node = root;
    for (const char of value) {
      if (!node.next.has(char)) node.next.set(char, { next: new Map(), end: false });
      node = node.next.get(char);
    }
    node.end = true;
  }
  const emit = (node) => {
    const options = [...node.next].map(([char, child]) => escapeChar(char) + emit(child));
    if (options.length === 0) return "";
    if (options.length === 1 && !node.end) return options[0];
    return `(${options.join("|")})${node.end ? "?" : ""}`;
  };
  return `^${emit(root)}$`;
}

// The values split, in sorted order, into as few patterns under `limit` as
// halving finds: one, unless the backlog is too long for one command line.
export function batches(values, limit = MAX_PATTERN) {
  const split = (list) => {
    const pattern = patternFor(list);
    if (pattern.length <= limit) return [pattern];
    if (list.length === 1) throw new Error(`the safe.directory value ${list[0]} is too long for one pattern`);
    const half = Math.ceil(list.length / 2);
    return [...split(list.slice(0, half)), ...split(list.slice(half))];
  };
  return values.length === 0 ? [] : split([...new Set(values)].sort());
}

export function pruneSafeDirectories({
  git = runGit,
  workspaces = WORKSPACES,
  exists = existsSync,
  dryRun = false,
  sleep = sleepSync,
  limit = MAX_PATTERN,
} = {}) {
  const before = readSafeDirectories(git, { sleep });
  const { stale, live, other } = sortEntries(before, workspaces, exists);
  const report = { dryRun, removed: 0, kept: live.length, other: other.length, writes: 0, failed: [] };
  if (dryRun || stale.length === 0) {
    report.removed = stale.length;
    return report;
  }
  for (const pattern of batches(stale, limit)) {
    const result = configCall(git, ["--unset-all", "safe.directory", pattern], { sleep });
    if (result.status === 0) {
      report.writes += 1;
    } else if (result.status !== NOTHING_MATCHED) {
      report.failed.push(`git config --unset-all safe.directory failed (exit ${result.status}): ${result.stderr.trim()}`);
    }
  }
  // Checked against the file, not git's exit codes: whatever is still listed
  // stays, and Archon may have added entries meanwhile.
  const after = new Set(readSafeDirectories(git, { sleep }));
  const left = stale.filter((entry) => after.has(entry));
  const lost = [...live, ...other].filter((entry) => !after.has(entry));
  report.removed = stale.length - left.length;
  if (left.length > 0) report.failed.push(`${left.length} stale entries are still listed, first ${left[0]}`);
  if (lost.length > 0) report.failed.push(`${lost.length} entries meant to stay are gone, first ${lost[0]}`);
  return report;
}

runCli({
  url: import.meta.url,
  name: "safedirs.mjs",
  commands: {
    // --dry-run=true changes nothing and reports how many entries would go.
    run: (args) => {
      const report = pruneSafeDirectories({ dryRun: flagOption(args["dry-run"] ?? "false", "--dry-run") });
      if (args.dir) saveReport(args.dir, REPORTS.safeDirectories, report);
      const err = failureSentence(report.failed, ["safe.directory check", "safe.directory checks"]);
      return { out: JSON.stringify(report, null, 2), code: err ? 1 : 0, err };
    },
  },
});
