// The daily review and the worktree-cleanup check command look at a
// worktree's own commits through one function, so they name the same commits.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { checkWorktree, runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { remoteProject } from "../../archon-worktree-cleanup/scripts/testing/launchfailed.mjs";
import { worktree } from "../../archon-worktree-cleanup/scripts/testing/repos.mjs";
import { worktreeState } from "./run-entries.mjs";

test("for one worktree the review and the check command name the same commits on no remote", (t) => {
  const wt = worktree(remoteProject(t), "archon/task-ahead");
  git(wt.path, ["commit", "-q", "--allow-empty", "-m", "first"]);
  git(wt.path, ["commit", "-q", "--allow-empty", "-m", "second"]);
  const [newest, older] = git(wt.path, ["rev-list", "--abbrev-commit", "-2", "HEAD"]).split(/\r?\n/u);

  const checked = checkWorktree(runGit, wt);
  const reviewed = worktreeState(runGit, wt.path);

  assert.equal(checked.removable, false);
  assert.equal(checked.reason, `its branch has 2 commit(s) on no remote (${newest}, ${older})`);
  assert.equal(reviewed.kind, "worktree");
  assert.equal(reviewed.keep, checked.reason);
});

test("the review still keeps a worktree for a stash, which the check command leaves alone", (t) => {
  const wt = worktree(remoteProject(t), "archon/task-stashed");
  writeFileSync(join(wt.path, "scratch.txt"), "unsaved\n");
  git(wt.path, ["stash", "push", "-q", "--include-untracked", "--message", "mine"]);
  assert.equal(git(wt.path, ["stash", "list"]).split(/\r?\n/u).length, 1);

  assert.deepEqual(checkWorktree(runGit, wt), { path: wt.path, removable: true, reason: null });
  assert.equal(worktreeState(runGit, wt.path).keep, "the repository has a stash");
});
