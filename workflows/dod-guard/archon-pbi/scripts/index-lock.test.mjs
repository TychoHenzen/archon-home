// #227: a killed git process left an empty index.lock in the run's checkout,
// and the switch that starts a stage failed on it until someone deleted the
// file by hand. Both switches that start a stage remove an empty lock that no
// running git process holds, and name it in their note.
import assert from "node:assert/strict";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { clearLeftoverLock } from "./index-lock.mjs";
import { branchFor } from "./issue-branch.mjs";
import { leaveLock } from "./testing/lock.mjs";
import { issueBranch, onGitHub } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";

test("E1: the switch onto a pull request's branch removes an empty leftover lock", (t) => {
  const { repo, origin, moveOnGitHub, switched } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  const remote = moveOnGitHub();
  const lock = leaveLock(repo);
  const out = switched();
  assert.equal(out.head, remote);
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
  assert.equal(onGitHub(origin, BRANCH), remote);
  assert.equal(existsSync(lock), false);
  assert.ok(out.note.includes(`Removed the empty leftover lock file ${lock}`), out.note);
});

test("E2: a build's start removes an empty leftover lock and switches to the new branch", (t) => {
  const { repo, base } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  const lock = leaveLock(repo);
  const taken = branchFor(repo, { repository: "o/r", number: 9, title: "Fix a thing", keep: false, base });
  assert.equal(taken.branch, "codex/9-fix-a-thing");
  assert.equal(git(repo, ["branch", "--show-current"]), taken.branch);
  assert.equal(existsSync(lock), false);
  assert.ok(taken.note.includes(`Removed the empty leftover lock file ${lock}`), taken.note);
});

test("Keeps: a build's start in a checkout with no lock has no lock note", (t) => {
  const { repo, base } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  const taken = branchFor(repo, { repository: "o/r", number: 9, title: "Fix a thing", keep: false, base });
  assert.equal(taken.note, "");
});

test("Keeps: a lock with content stays and stops the switch", (t) => {
  const { repo, checkout } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  const lock = leaveLock(repo, "half a write\n");
  assert.equal(clearLeftoverLock(repo), "");
  const result = checkout();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("index.lock"), result.stderr);
  assert.equal(statSync(lock).size, 13);
});

test("Keeps: a lock for a ref rather than the index stays", (t) => {
  const { repo } = issueBranch(t, BRANCH);
  const ref = join(git(repo, ["rev-parse", "--absolute-git-dir"]), "refs", "heads", `${BRANCH}.lock`);
  writeFileSync(ref, "");
  assert.equal(clearLeftoverLock(repo), "");
  assert.equal(existsSync(ref), true);
});
