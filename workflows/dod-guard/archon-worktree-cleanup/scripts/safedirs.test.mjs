import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "./cleanup.mjs";
import {
  ATTEMPTS,
  batches,
  isRunWorktree,
  patternFor,
  pruneSafeDirectories,
  readSafeDirectories,
  sortEntries,
} from "./safedirs.mjs";

// No test may reach the owner's ~/.gitconfig. Every git these tests start,
// and every git the script under test starts, reads and writes the file
// GIT_CONFIG_GLOBAL names. Each test points it at a scratch file; until one
// does, it names a file in the temp folder that no test writes on purpose.
process.env.GIT_CONFIG_GLOBAL = join(tmpdir(), `safedirs-guard-${randomUUID()}.gitconfig`);

// A global config in a scratch folder holding `entries` as safe.directory
// values, between two other sections the prune must leave alone.
function globalConfig(t, entries) {
  const root = scratch(t, "safedirs-");
  const file = join(root, ".gitconfig");
  const value = (entry) => `"${entry.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const text = [
    "[user]",
    "\tname = t",
    "[safe]",
    ...entries.map((entry) => `\tdirectory = ${value(entry)}`),
    "[core]",
    "\tlongpaths = true",
    "",
  ].join("\n");
  writeFileSync(file, text);
  const saved = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = file;
  t.after(() => {
    process.env.GIT_CONFIG_GLOBAL = saved;
  });
  return { file };
}

// A run worktree folder that exists.
function liveWorktree(workspaces, ...branch) {
  const path = join(workspaces, "o", "p", "worktrees", ...branch);
  mkdirSync(path, { recursive: true });
  return path;
}

// A git that records the config writes and hands every call to the real git.
function recordingGit(calls) {
  return (cwd, args) => {
    if (args.includes("--unset-all")) calls.push(args.at(-1));
    return runGit(cwd, args);
  };
}

const noSleep = () => {};

test("it removes the entries of run worktrees that are gone in one write and keeps every other entry", (t) => {
  const root = scratch(t, "safedirs-ws-");
  const workspaces = join(root, "workspaces");
  const gone = join(workspaces, "o", "p", "worktrees", "archon", "task-gone");
  // A branch folder may hold any character Windows allows, regex ones too.
  const odd = join(workspaces, "o", "p", "worktrees", "fix", "a+b(c){1}.d[1]$^");
  // Archon writes backslashes; an entry written by hand may use slashes.
  const slashed = join(workspaces, "_local", "q", "worktrees", "codex", "9-x").replaceAll("\\", "/");
  const prefix = join(workspaces, "o", "p", "worktrees", "archon", "task-1");
  const live = liveWorktree(workspaces, "archon", "task-10");
  const kept = [live, join(workspaces, "o", "p", "source"), "C:/Users/someone/.claude", "relative/path", "*"];
  const { file } = globalConfig(t, [gone, kept[0], odd, kept[1], slashed, kept[2], prefix, kept[3], kept[4]]);
  const calls = [];

  const report = pruneSafeDirectories({ git: recordingGit(calls), workspaces, sleep: noSleep });

  assert.deepEqual(report, { dryRun: false, removed: 4, kept: 1, other: 4, writes: 1, failed: [] });
  assert.equal(calls.length, 1);
  assert.deepEqual(readSafeDirectories(), kept);
  assert.equal(runGit(root, ["config", "--global", "user.name"]).stdout.trim(), "t");
  assert.equal(runGit(root, ["config", "--global", "core.longpaths"]).stdout.trim(), "true");
  assert.match(readFileSync(file, "utf8"), /^\[core\]$/mu);
});

test("a dry run counts the entries that would go and writes nothing", (t) => {
  const root = scratch(t, "safedirs-ws-");
  const workspaces = join(root, "workspaces");
  const live = liveWorktree(workspaces, "archon", "task-live");
  const gone = join(workspaces, "o", "p", "worktrees", "archon", "task-gone");
  const { file } = globalConfig(t, [gone, live]);
  const text = readFileSync(file, "utf8");
  const calls = [];

  const report = pruneSafeDirectories({ git: recordingGit(calls), workspaces, dryRun: true, sleep: noSleep });

  assert.deepEqual(report, { dryRun: true, removed: 1, kept: 1, other: 0, writes: 0, failed: [] });
  assert.deepEqual(calls, []);
  assert.equal(readFileSync(file, "utf8"), text);
});

test("with no stale entry, or no entry at all, it makes no write", (t) => {
  const root = scratch(t, "safedirs-ws-");
  const workspaces = join(root, "workspaces");
  const live = liveWorktree(workspaces, "archon", "task-live");
  const calls = [];
  globalConfig(t, [live, "C:/elsewhere"]);
  const some = pruneSafeDirectories({ git: recordingGit(calls), workspaces, sleep: noSleep });
  globalConfig(t, []);
  const none = pruneSafeDirectories({ git: recordingGit(calls), workspaces, sleep: noSleep });

  assert.deepEqual(some, { dryRun: false, removed: 0, kept: 1, other: 1, writes: 0, failed: [] });
  assert.deepEqual(none, { dryRun: false, removed: 0, kept: 0, other: 0, writes: 0, failed: [] });
  assert.deepEqual(calls, []);
});

test("a backlog too long for one pattern goes in a few writes, each under the limit", (t) => {
  const root = scratch(t, "safedirs-ws-");
  const workspaces = join(root, "workspaces");
  const gone = Array.from({ length: 60 }, () => join(workspaces, "o", "p", "worktrees", "archon", randomUUID()));
  const live = liveWorktree(workspaces, "archon", "task-live");
  globalConfig(t, [...gone, live]);
  const calls = [];

  const report = pruneSafeDirectories({ git: recordingGit(calls), workspaces, sleep: noSleep, limit: 900 });

  assert.ok(calls.length > 1, `expected several writes, got ${calls.length}`);
  assert.ok(calls.every((pattern) => pattern.length <= 900));
  assert.deepEqual(report, { dryRun: false, removed: 60, kept: 1, other: 0, writes: calls.length, failed: [] });
  assert.deepEqual(readSafeDirectories(), [live]);
});

test("a config file another git is writing is tried again, and one that stays locked fails the run", (t) => {
  const root = scratch(t, "safedirs-ws-");
  const workspaces = join(root, "workspaces");
  const gone = join(workspaces, "o", "p", "worktrees", "archon", "task-gone");
  const locked = { status: 255, stdout: "", stderr: "error: could not lock config file C:/x/.gitconfig: File exists\n" };
  const busyFor = (count) => {
    let left = count;
    return (cwd, args) => {
      if (args.includes("--unset-all") && left > 0) {
        left -= 1;
        return locked;
      }
      return runGit(cwd, args);
    };
  };

  globalConfig(t, [gone]);
  const sleeps = [];
  const freed = pruneSafeDirectories({ git: busyFor(2), workspaces, sleep: (ms) => sleeps.push(ms) });
  assert.deepEqual(freed, { dryRun: false, removed: 1, kept: 0, other: 0, writes: 1, failed: [] });
  assert.equal(sleeps.length, 2);

  globalConfig(t, [gone]);
  const stuck = pruneSafeDirectories({ git: busyFor(ATTEMPTS), workspaces, sleep: noSleep });
  assert.equal(stuck.removed, 0);
  assert.equal(stuck.writes, 0);
  assert.match(stuck.failed[0], /exit 255\): error: could not lock config file/u);
  assert.match(stuck.failed[1], /^1 stale entries are still listed/u);
  assert.deepEqual(readSafeDirectories(), [gone]);
});

test("it checks the file afterwards rather than trusting git's exit code", (t) => {
  const root = scratch(t, "safedirs-ws-");
  const workspaces = join(root, "workspaces");
  const gone = join(workspaces, "o", "p", "worktrees", "archon", "task-gone");
  const live = liveWorktree(workspaces, "archon", "task-live");
  // A write that matched everything, as a broken pattern would.
  const greedy = (cwd, args) => runGit(cwd, args.includes("--unset-all") ? [...args.slice(0, -1), "^.*$"] : args);

  globalConfig(t, [gone, live]);
  const report = pruneSafeDirectories({ git: greedy, workspaces, sleep: noSleep });

  assert.equal(report.removed, 1);
  assert.deepEqual(report.failed, [`1 entries meant to stay are gone, first ${live}`]);
});

test("only a folder under <workspaces>/<owner>/<project>/worktrees/ counts as a run worktree", () => {
  const ws = join(tmpdir(), "home", ".archon", "workspaces");
  const yes = [
    join(ws, "o", "p", "worktrees", "b"),
    join(ws, "o", "p", "worktrees", "archon", "task-1"),
    join(ws, "o", "p", "worktrees", "b").replaceAll("\\", "/"),
  ];
  const no = [
    join(ws, "o", "p", "worktrees"),
    join(ws, "o", "p", "source"),
    join(ws, "o", "worktrees", "b"),
    join(ws, "..", "elsewhere", "o", "p", "worktrees", "b"),
    join(ws, "o", "p", "worktrees", "..", "..", "x", "y"),
    "relative/o/p/worktrees/b",
    "*",
    "",
  ];
  if (process.platform === "win32") {
    yes.push(join(ws, "o", "p", "WORKTREES", "b"));
    no.push("Z:\\a\\worktrees\\b", "\\\\server\\share\\worktrees\\b");
  }
  for (const entry of yes) assert.equal(isRunWorktree(ws, entry), true, entry);
  for (const entry of no) assert.equal(isRunWorktree(ws, entry), false, entry);
});

test("sortEntries keeps a run worktree that exists and anything that is no run worktree", () => {
  const ws = join(tmpdir(), "home", ".archon", "workspaces");
  const live = join(ws, "o", "p", "worktrees", "live");
  const gone = join(ws, "o", "p", "worktrees", "gone");
  const source = join(ws, "o", "p", "source");
  const sorted = sortEntries([live, gone, source], ws, (path) => path === live);
  assert.deepEqual(sorted, { stale: [gone], live: [live], other: [source] });
});

test("patternFor refuses an empty list or value, and batches gives no pattern for none", () => {
  assert.throws(() => patternFor([]), /needs values/u);
  assert.throws(() => patternFor(["C:\\a", ""]), /none of them empty/u);
  assert.deepEqual(batches([]), []);
});

test("patternFor matches exactly its values, sharing their common beginnings", () => {
  const values = ["C:\\w\\a", "C:\\w\\ab", "C:\\w\\b.c", "C:\\w\\b(c)"];
  const pattern = patternFor(values);
  assert.equal(pattern, "^C:\\\\w\\\\(a(b)?|b(\\.c|\\(c\\)))$");
  // The extended regex this writes reads the same in JavaScript.
  const regex = new RegExp(pattern, "u");
  for (const value of values) assert.match(value, regex);
  for (const other of ["C:\\w\\", "C:\\w\\abc", "C:\\w\\bxc", "C:\\w\\b", "c:\\w\\a", "C:/w/a"]) {
    assert.doesNotMatch(other, regex);
  }
});
