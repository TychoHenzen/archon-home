// #267, E1: a worker run whose checkout finds the issue's branch held by another
// live run of the same issue steps aside. It ends without failing, names the
// other run, and leaves that run's worktree and branch alone.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { ASIDE_FILE } from "./aside.mjs";
import { checkoutBranch } from "./branch.mjs";
import { issueBranch } from "./testing/origin.mjs";
import { BRANCH, HOLDER, OWN, collision, liveRun } from "./testing/step-aside.mjs";

test("E1: a branch another live run of the issue holds is not switched to, and that run is named", (t) => {
  const { repo, base, worktree, dir, step } = collision(t, (path) => [liveRun(path, { id: OWN }), liveRun(path)]);
  const before = git(worktree, ["rev-parse", "HEAD"]);
  const out = step();
  assert.equal(out.aside, HOLDER);
  assert.ok(out.note.includes(`run ${HOLDER}`) && out.note.includes(BRANCH), out.note);
  assert.equal(git(repo, ["branch", "--show-current"]), base);
  assert.equal(git(worktree, ["branch", "--show-current"]), BRANCH);
  assert.equal(git(worktree, ["rev-parse", "HEAD"]), before);
  assert.equal(git(worktree, ["status", "--porcelain"]), "");
  assert.equal(JSON.parse(readFileSync(join(dir, ASIDE_FILE), "utf8")).run, HOLDER);
});

test("Keeps: a branch that a run which has ended left in its worktree still fails the switch", (t) => {
  const { step } = collision(t, () => []);
  assert.throws(step, /already (used by|checked out at)|is checked out/iu);
});

test("Keeps: a live run of another issue that works in that worktree is no holder", (t) => {
  const { step } = collision(t, (path) => [liveRun(path, { issue: "4" })]);
  assert.throws(step);
});

test("Keeps: a switch that no other worktree holds makes no call to Archon and says aside is empty", (t) => {
  const { repo, base, dir, switched } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  const runs = () => assert.fail("Archon is asked only when another worktree holds the branch");
  const out = checkoutBranch(repo, { branch: BRANCH, issue: 3, owner: "complete-pr", dir }, { runs });
  assert.equal(out.aside, "");
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
  assert.equal(existsSync(join(dir, ASIDE_FILE)), false);
  assert.equal(switched().aside, "");
});
