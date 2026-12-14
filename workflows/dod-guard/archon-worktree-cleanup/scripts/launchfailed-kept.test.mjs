// The locked worktrees the launch-failed pass keeps, with its reason.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "./cleanup.mjs";
import { removeLeftBehind } from "./launchfailed.mjs";
import {
  failed,
  fakeArchon,
  left,
  NOTE,
  record,
  remoteProject,
} from "./testing/launchfailed.mjs";
import { commitOnNoRemote, worktree } from "./testing/repos.mjs";

test("a worktree with a submodule commit on no remote stays", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "33333333");
  commitOnNoRemote(wt);
  const { archon } = fakeArchon({ [p.repo]: failed("33333333") });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.equal(report.kept.length, 1);
  const [{ reason }] = report.kept;
  assert.match(reason, /submodule Assets has 1 commit\(s\) on no remote/u);
  assert.equal(existsSync(join(wt.path, "Assets", "b.txt")), true);
});

test("a worktree whose own commit is on no remote is never removed", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "44444444");
  writeFileSync(join(wt.path, "y.txt"), "y\n");
  git(wt.path, ["add", "y.txt"]);
  git(wt.path, ["commit", "-q", "-m", "only here"]);
  const { archon } = fakeArchon({ [p.repo]: failed("44444444") });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  const [{ reason }] = report.kept;
  assert.equal(reason, "its branch has 1 commit(s) on no remote");
  assert.equal(existsSync(wt.path), true);
});

test("a run Archon cannot answer for keeps its worktree, with why", (t) => {
  const p = remoteProject(t);
  const finished = left(p, "77777777");
  const broken = left(p, "88888888");
  const other = left(p, "99999999", { workflow: "pbi-merge-queue" });
  const unnamed = worktree(p, "archon/scratch-fix");
  git(p.repo, ["worktree", "lock", "--reason", NOTE, unnamed.path]);
  const runs = {
    77777777: record("77777777", "completed"),
    88888888: "database is locked",
    99999999: record("99999999", "failed", "pbi-refine-queue"),
  };
  const { archon } = fakeArchon({ [p.repo]: runs });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual([report.removed, report.failed], [[], []]);
  const why = new Map(report.kept.map((one) => [one.branch, one.reason]));
  assert.match(why.get(finished.branch), /is completed, which is neither/u);
  const unsaid = /could not say what became of run 88888888: .*is locked/u;
  assert.match(why.get(broken.branch), unsaid);
  const mismatch = /is a pbi-refine-queue run, not pbi-merge-queue/u;
  assert.match(why.get(other.branch), mismatch);
  assert.match(why.get(unnamed.branch), /does not name a run/u);
  for (const { path } of [finished, broken, other, unnamed]) {
    assert.equal(existsSync(path), true);
  }
});
