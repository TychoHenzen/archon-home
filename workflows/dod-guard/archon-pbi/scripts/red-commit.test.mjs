// A red test of the test-first build is committed and never pushed: it goes
// out with the change that makes it pass (tdd-cli.mjs). So a stage that
// stops after its red commit must not put that commit on the issue's branch
// (#111). Its `Red` trailer is what tells publishBranch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { keptName, publishBranch } from "./publish.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";
import { stoppedFix } from "./testing/settle.mjs";

const BRANCH = "codex/3-fix-the-queue";
const RED = "Test E1: one box (#3)\n\nRed: E1";
const publish = (repo) => publishBranch(repo, { branch: BRANCH, issue: 3 });

test("a red test alone goes to a kept/ branch, again and again", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const level = onGitHub(origin, BRANCH);
  const red = commitFile(repo, "red.txt", RED);
  const out = publish(repo);
  assert.deepEqual([out.pushed, out.kept], [0, keptName(3, red)]);
  assert.equal(onGitHub(origin, BRANCH), level);
  assert.equal(onGitHub(origin, out.kept), red);
  assert.deepEqual(publish(repo), out);
});

test("the commits under a red test go to the branch, the test not", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const green = commitFile(repo, "green.txt");
  const red = commitFile(repo, "red.txt", RED);
  const out = publish(repo);
  assert.deepEqual([out.pushed, out.kept], [1, keptName(3, red)]);
  assert.equal(onGitHub(origin, BRANCH), green);
  assert.equal(onGitHub(origin, out.kept), red);
});

test("a red test goes to the branch with the change that passes it", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  commitFile(repo, "red.txt", RED);
  const green = commitFile(repo, "green.txt", "Pass E1 case 1 (#3)");
  const out = publish(repo);
  assert.deepEqual([out.pushed, out.kept], [2, ""]);
  assert.equal(onGitHub(origin, BRANCH), green);
});

test("a stage that stops after its red commit leaves the branch alone", (t) => {
  const { repo, origin, switched } = issueBranch(t, BRANCH);
  const level = onGitHub(origin, BRANCH);
  const red = commitFile(repo, "red.txt", RED);
  const settled = stoppedFix(t, BRANCH)(repo);
  assert.equal(onGitHub(origin, BRANCH), level);
  assert.equal(onGitHub(origin, keptName(3, red)), red);
  assert.ok(settled.published.includes(keptName(3, red)), settled.published);
  git(repo, ["switch", "-q", "--detach"]);
  const next = switched();
  assert.deepEqual([next.head, next.pushed], [level, 0]);
  assert.equal(git(repo, ["rev-parse", BRANCH]), level);
});
