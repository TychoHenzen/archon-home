// Each script that moves a run's checkout to another branch moves its
// submodules to the commit that branch records. The base branch records one
// commit of Assets and the issue branch another.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { addAssets, commitAll, git, moveAssets } from "../../archon-shared/scripts/testing.mjs";
import { detachAtBase } from "./detach.mjs";
import { branchFor, resumeBranch } from "./issue-branch.mjs";
import { undoKept } from "./kept-undo.mjs";
import { keptSubject } from "./kept.mjs";
import { issueBranch } from "./testing/origin.mjs";

const BRANCH = "codex/3-moved-assets";

const assetsAt = (repo) => git(join(repo, "Assets"), ["rev-parse", "HEAD"]);
const update = (repo) => git(repo, ["submodule", "update", "--recursive", "-q"]);

// The checkout is on the base branch, with Assets at the commit it records.
// `old` is that commit and `moved` the one GitHub's issue branch records.
function behind(t) {
  const run = issueBranch(t, BRANCH);
  git(run.repo, ["switch", "-q", run.base]);
  const assets = addAssets(t, run.repo);
  const old = assetsAt(run.repo);
  git(run.repo, ["push", "-q", "origin", run.base]);
  git(run.repo, ["switch", "-q", "-C", BRANCH]);
  const moved = moveAssets(run.repo, assets, "two\n");
  commitAll(run.repo, "Move Assets (#3)");
  git(run.repo, ["push", "-q", "origin", BRANCH]);
  git(run.repo, ["switch", "-q", run.base]);
  update(run.repo);
  assert.equal(assetsAt(run.repo), old);
  return { ...run, assets, old, moved };
}

test("the checkout node moves the submodules to what the branch records", (t) => {
  const run = behind(t);
  const result = run.checkout();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(assetsAt(run.repo), run.moved);
});

// An earlier root's branch can leave its submodule commit behind, which the
// clean check would otherwise refuse.
test("the checkout node first puts back a submodule left elsewhere", (t) => {
  const run = behind(t);
  git(join(run.repo, "Assets"), ["checkout", "-q", run.moved]);
  const result = run.checkout();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(assetsAt(run.repo), run.moved);
});

test("a build that resumes a branch moves its submodules", (t) => {
  const run = behind(t);
  resumeBranch(run.repo, { branch: BRANCH, issue: 3, keep: false });
  assert.equal(assetsAt(run.repo), run.moved);
});

test("a build that makes a branch moves to the base's submodules", (t) => {
  const run = behind(t);
  git(run.repo, ["switch", "-q", BRANCH]);
  update(run.repo);
  branchFor(run.repo, { number: 4, title: "Next", keep: false, base: run.base });
  assert.equal(assetsAt(run.repo), run.old);
});

test("undoing a kept commit moves the submodules back", (t) => {
  const run = behind(t);
  git(run.repo, ["switch", "-q", BRANCH]);
  update(run.repo);
  moveAssets(run.repo, run.assets, "three\n");
  commitAll(run.repo, keptSubject(3, "next-ticket"));
  git(run.repo, ["push", "-q", "origin", BRANCH]);
  undoKept(run.repo, { branch: BRANCH, issue: 3 });
  assert.equal(assetsAt(run.repo), run.moved);
});

// Answers `gh repo view` with `branch` as the default branch.
const defaultBranch = (name) => () => ({
  status: 0,
  stdout: JSON.stringify({ defaultBranchRef: { name } }),
  stderr: "",
});

test("the discovery and follow-up workers move the default branch's submodules", (t) => {
  const run = behind(t);
  detachAtBase(run.repo, defaultBranch(BRANCH));
  assert.equal(assetsAt(run.repo), run.moved);
});
