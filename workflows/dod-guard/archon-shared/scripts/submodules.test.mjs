import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { discardSubmodules, syncSubmodules } from "./submodules.mjs";
import { addAssets, commitAll, git, initRepo, moveAssets, scratch } from "./testing.mjs";

// A repository with an Assets submodule and a `fix` branch that moves Assets
// to a commit made after `work` cloned everything, so work's own Assets
// clone lacks it. `work` is still on the default branch.
function fixBranch(t) {
  const origin = initRepo(t, "sub-origin-");
  writeFileSync(join(origin, "readme.txt"), "x\n");
  commitAll(origin);
  const assets = addAssets(t, origin);
  const work = scratch(t, "sub-work-");
  git(work, ["clone", "-q", "--recurse-submodules", origin, "."]);
  git(origin, ["switch", "-q", "-c", "fix"]);
  const fixed = moveAssets(origin, assets, "two\n");
  commitAll(origin, "fix the asset");
  return { work, fixed };
}

function switchToFix(work) {
  git(work, ["fetch", "-q", "origin", "fix"]);
  git(work, ["switch", "-q", "--track", "origin/fix"]);
}

test("syncSubmodules fetches and checks out the submodule commit a switched-to branch records", (t) => {
  const { work, fixed } = fixBranch(t);
  switchToFix(work);
  assert.match(git(work, ["status", "--porcelain"]), /Assets/u, "a plain switch leaves Assets at the old commit");
  syncSubmodules(work);
  assert.equal(git(join(work, "Assets"), ["rev-parse", "HEAD"]), fixed);
  assert.equal(git(work, ["status", "--porcelain"]), "");
});

test("syncSubmodules stops on submodule edits the move would overwrite and keeps them", (t) => {
  const { work } = fixBranch(t);
  writeFileSync(join(work, "Assets", "a.txt"), "mine\n");
  switchToFix(work);
  assert.throws(() => syncSubmodules(work), /a\.txt/u);
  assert.equal(readFileSync(join(work, "Assets", "a.txt"), "utf8"), "mine\n");
});

test("discardSubmodules drops a moved submodule checkout, its edits and its untracked files", (t) => {
  const repo = initRepo(t, "sub-discard-");
  writeFileSync(join(repo, "readme.txt"), "x\n");
  commitAll(repo);
  const assets = addAssets(t, repo);
  const recorded = git(join(repo, "Assets"), ["rev-parse", "HEAD"]);
  moveAssets(repo, assets, "two\n");
  writeFileSync(join(repo, "Assets", "a.txt"), "mine\n");
  writeFileSync(join(repo, "Assets", "new.txt"), "stray\n");
  discardSubmodules(repo);
  assert.equal(git(join(repo, "Assets"), ["rev-parse", "HEAD"]), recorded);
  assert.equal(git(join(repo, "Assets"), ["status", "--porcelain", "-uall"]), "");
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});

test("both leave a submodule the checkout never initialized uninitialized", (t) => {
  const origin = initRepo(t, "sub-origin-");
  writeFileSync(join(origin, "readme.txt"), "x\n");
  commitAll(origin);
  addAssets(t, origin);
  const work = scratch(t, "sub-bare-");
  git(work, ["clone", "-q", origin, "."]);
  syncSubmodules(work);
  discardSubmodules(work);
  assert.deepEqual(readdirSync(join(work, "Assets")), []);
  assert.equal(git(work, ["submodule", "status"]).startsWith("-"), true);
});

test("both are no-ops in a repository without submodules", (t) => {
  const repo = initRepo(t, "sub-none-");
  writeFileSync(join(repo, "readme.txt"), "x\n");
  commitAll(repo);
  syncSubmodules(repo);
  discardSubmodules(repo);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});

// `git submodule` takes seconds on Windows even when it finds nothing to do,
// so a checkout with no `.gitmodules` never reaches it. A folder that is no
// repository makes any git call fail, which shows none was made.
test("both start no git where the checkout tracks no .gitmodules", (t) => {
  const folder = scratch(t, "sub-no-git-");
  assert.throws(() => git(folder, ["submodule", "update"]), /not a git repository/u);
  syncSubmodules(folder);
  discardSubmodules(folder);
});
