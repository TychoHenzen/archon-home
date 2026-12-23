// What the launch-failed pass leaves alone, and how it reports git's failures.
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { NO_GIT_ENTRY, runGit } from "./cleanup.mjs";
import { failureSentence } from "./failures.mjs";
import { removeLeftBehind } from "./launchfailed.mjs";
import {
  branches,
  failed,
  fakeArchon,
  left,
  remoteProject,
} from "./testing/launchfailed.mjs";
import { worktree } from "./testing/repos.mjs";

test("only the lock Archon sets while building a worktree counts", (t) => {
  const p = remoteProject(t);
  const mine = worktree(p, "archon/task-pbi-refine-queue-aaaaaaaa");
  const note = "keep this one, it is mine";
  git(p.repo, ["worktree", "lock", "--reason", note, mine.path]);
  const bare = worktree(p, "archon/task-pbi-refine-queue-bbbbbbbb");
  git(p.repo, ["worktree", "lock", bare.path]);
  const free = worktree(p, "archon/task-pbi-refine-queue-cccccccc");
  const runs = failed("aaaaaaaa", "bbbbbbbb", "cccccccc");
  const { archon, calls } = fakeArchon({ [p.repo]: runs });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report, { removed: [], kept: [], failed: [] });
  assert.deepEqual(calls, ["project list --json"]);
  for (const { path } of [mine, bare, free]) {
    assert.equal(existsSync(path), true);
  }
  assert.equal(existsSync(join(p.repo, "Assets", "a.txt")), true);
});

test("a branch Archon did not make for the worktree stays", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "dddddddd");
  git(wt.path, ["checkout", "-q", "-b", "codex/9-someone-elses"]);
  const { archon } = fakeArchon({ [p.repo]: failed("dddddddd") });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.equal(report.removed[0].branch, "codex/9-someone-elses");
  assert.equal(report.removed[0].branchDeleted, false);
  assert.deepEqual(report.failed, []);
  assert.equal(existsSync(wt.path), false);
  assert.equal(branches(p.repo).includes("codex/9-someone-elses"), true);
});

test("a repository git cannot list fails the report, not the rest", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "eeeeeeee");
  const broken = remoteProject(t);
  const projects = { [broken.repo]: {}, [p.repo]: failed("eeeeeeee") };
  const { archon } = fakeArchon(projects);
  const stderr = "fatal: unable to read the index\n";
  const unreadable = (cwd, args) =>
    cwd === broken.repo && args[0] === "worktree" && args[1] === "list"
      ? { status: 128, stdout: "", stderr }
      : runGit(cwd, args);

  const report = removeLeftBehind({ archon, git: unreadable });

  assert.equal(report.failed.length, 1);
  assert.equal(report.failed[0].path, broken.repo);
  assert.match(report.failed[0].error, /fatal: unable to read the index/u);
  assert.ok(failureSentence(report.failed, ["locked worktree", "locked worktrees"]));
  assert.deepEqual(report.kept, []);
  assert.equal(report.removed.length, 1);
  assert.equal(existsSync(wt.path), false);
});

test("a removal git refuses fails the report and the worktree stays", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "ffffffff");
  const { archon } = fakeArchon({ [p.repo]: failed("ffffffff") });
  const stderr = "fatal: Permission denied\n";
  const refusing = (cwd, args) => {
    const [command, action] = args;
    if (command !== "worktree" || action !== "remove") {
      return runGit(cwd, args);
    }
    return { status: 128, stdout: "", stderr };
  };

  const report = removeLeftBehind({ archon, git: refusing });

  assert.deepEqual(report.removed, []);
  assert.equal(report.failed.length, 1);
  const [{ error }] = report.failed;
  assert.match(error, /git worktree remove failed: fatal: Permission denied/u);
  assert.equal(existsSync(wt.path), true);
});

test("a locked folder that lost its .git entry stays and is listed, not failed", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "0d56c2fb");
  rmSync(join(wt.path, ".git"));
  const { archon } = fakeArchon({ [p.repo]: failed("0d56c2fb") });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual([report.removed, report.failed], [[], []]);
  assert.equal(report.kept.length, 1);
  assert.equal(report.kept[0].reason, NO_GIT_ENTRY);
  assert.equal(existsSync(wt.path), true);
});
