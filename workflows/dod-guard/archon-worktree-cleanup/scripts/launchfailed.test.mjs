// Which locked worktrees the launch-failed pass removes.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "./cleanup.mjs";
import { removeLeftBehind } from "./launchfailed.mjs";
import {
  branches,
  cutOffClone,
  failed,
  fakeArchon,
  isListed,
  left,
  record,
  remoteProject,
} from "./testing/launchfailed.mjs";

test("E1: a failed run's worktree with nothing to lose is removed", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "f7e3d957");
  const { archon } = fakeArchon({ [p.repo]: failed("f7e3d957") });

  const report = removeLeftBehind({ archon, git: runGit });

  const [removed] = report.removed;
  assert.equal(report.removed.length, 1);
  assert.equal(removed.branch, "archon/task-pbi-refine-queue-f7e3d957");
  assert.equal(removed.ended, "failed");
  assert.equal(removed.run, record("f7e3d957", "failed").id);
  assert.equal(removed.branchDeleted, true);
  assert.deepEqual([report.kept, report.failed], [[], []]);
  assert.equal(existsSync(wt.path), false);
  assert.equal(isListed(p.repo, wt.path), false);
  assert.equal(branches(p.repo).includes(wt.branch), false);
  assert.equal(existsSync(join(p.repo, "Assets", "a.txt")), true);
});

test("E2: a failed run's worktree with changes stays and is listed", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "35f750af");
  writeFileSync(join(wt.path, "x.txt"), "changed\n");
  const { archon } = fakeArchon({ [p.repo]: failed("35f750af") });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.equal(report.kept.length, 1);
  const [kept] = report.kept;
  assert.equal(kept.branch, "archon/task-pbi-refine-queue-35f750af");
  assert.match(kept.reason, /uncommitted changes \(M x\.txt\)/u);
  assert.equal(existsSync(join(wt.path, "x.txt")), true);
  assert.equal(git(wt.path, ["diff", "--stat"]).includes("x.txt"), true);
  assert.equal(isListed(p.repo, wt.path), true);
  assert.equal(branches(p.repo).includes(wt.branch), true);
});

test("a submodule clone cut off before its first commit goes", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "13131313");
  cutOffClone(wt);
  const { archon } = fakeArchon({ [p.repo]: failed("13131313") });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual([report.failed, report.kept], [[], []]);
  assert.equal(report.removed.length, 1);
  assert.equal(existsSync(wt.path), false);
});
