// publishBranch (#111): which commits of a local issue branch go to GitHub's
// copy of it, which go to a kept/ branch, and which stay local.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { keptName, publishBranch } from "./publish.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";
const publish = (repo, branch = BRANCH) =>
  publishBranch(repo, { branch, issue: 3 });
const result = (branch, sha, more = {}) => {
  return { branch, sha, pushed: 0, kept: "", ...more };
};

test("a branch GitHub deleted, such as a merged one, stays deleted", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  git(origin, ["branch", "-q", "-D", BRANCH]);
  const sha = commitFile(repo, "after.txt");
  assert.deepEqual(publish(repo), result(BRANCH, sha));
  const probe = ["rev-parse", "--verify", "-q", BRANCH];
  assert.equal(spawnSync("git", probe, { cwd: origin }).status, 1);
});

test("what a stopped session committed is pushed, once", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const half = commitFile(repo, "half.js", "Half of the criteria (#3)");
  git(repo, ["switch", "-q", "--detach"]);
  assert.deepEqual(publish(repo), result(BRANCH, half, { pushed: 1 }));
  assert.equal(onGitHub(origin, BRANCH), half);
  assert.equal(publish(repo).pushed, 0);
  const never = "codex/3-never-made";
  assert.deepEqual(publish(repo, never), result(never, ""));
});

test("a diverged branch's commit goes to a kept/ branch alone", (t) => {
  const { repo, origin, base } = issueBranch(t, BRANCH);
  const half = commitFile(repo, "half.js");
  publish(repo);
  git(repo, ["reset", "-q", "--hard", base]);
  const other = commitFile(repo, "other.js", "A different history");
  const kept = keptName(3, other);
  assert.deepEqual(publish(repo), result(BRANCH, other, { kept }));
  assert.equal(onGitHub(origin, BRANCH), half);
  assert.equal(onGitHub(origin, kept), other);
});
