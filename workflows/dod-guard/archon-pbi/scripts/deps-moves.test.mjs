// Each script that moves a run's checkout to another branch installs that
// branch's dependencies after the move. The branch the checkout leaves pins
// dep 1.0.0 and has it installed, and the branch it goes to pins 2.0.0.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commitAll, git } from "../../archon-shared/scripts/testing.mjs";
import { installDependencies } from "./deps.mjs";
import { detachAtBase } from "./detach.mjs";
import { branchFor, resumeBranch } from "./issue-branch.mjs";
import { undoKept } from "./kept-undo.mjs";
import { keptSubject } from "./kept.mjs";
import { installedVersion, pinDep } from "./testing/deps-lockfiles.mjs";
import { behind, defaultBranch } from "./testing/moves.mjs";

const BRANCH = "codex/3-new-lockfile";

test("the checkout node installs the branch's dependencies", (t) => {
  const run = behind(t, BRANCH);
  const result = run.checkout();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).head, git(run.repo, ["rev-parse", "HEAD"]));
  assert.equal(installedVersion(run.repo), "2.0.0");
});

test("a build that resumes a branch installs its dependencies", (t) => {
  const { repo } = behind(t, BRANCH);
  resumeBranch(repo, { branch: BRANCH, issue: 3, keep: false });
  assert.equal(installedVersion(repo), "2.0.0");
});

test("a build that makes a branch installs the base's dependencies", (t) => {
  const run = behind(t, BRANCH);
  git(run.repo, ["switch", "-q", BRANCH]);
  installDependencies({ repo: run.repo });
  const taken = branchFor(run.repo, { number: 4, title: "Next", keep: false, base: run.base });
  assert.equal(taken.branch, "codex/4-next");
  assert.equal(installedVersion(run.repo), "1.0.0");
});

// A commit that an earlier stop made on the issue branch, which changed the
// lockfile: undoing it changes the lockfile back.
test("undoing a kept commit installs what the branch pins again", (t) => {
  const run = behind(t, BRANCH);
  git(run.repo, ["switch", "-q", BRANCH]);
  pinDep(t, run.repo, { dep: "3.0.0" });
  commitAll(run.repo, keptSubject(3, "next-ticket"));
  git(run.repo, ["push", "-q", "origin", BRANCH]);
  installDependencies({ repo: run.repo });
  undoKept(run.repo, { branch: BRANCH, issue: 3 });
  assert.equal(installedVersion(run.repo), "2.0.0");
});

test("the discovery and follow-up workers install the default branch's", (t) => {
  const { repo } = behind(t, BRANCH);
  detachAtBase(repo, defaultBranch(BRANCH));
  assert.equal(installedVersion(repo), "2.0.0");
});
