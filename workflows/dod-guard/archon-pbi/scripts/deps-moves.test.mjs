// Each script that moves a run's checkout to another branch installs that
// branch's dependencies after the move. The branch the checkout leaves pins
// dep 1.0.0 and has it installed, and the branch it goes to pins 2.0.0.
import assert from "node:assert/strict";
import { test } from "node:test";
import { detachAtBase as discoveryDetach } from "../../archon-pbi-discovery-queue/scripts/collect.mjs";
import { detachAtBase as followUpDetach } from "../../archon-pbi-follow-up-queue/scripts/collect.mjs";
import { commitAll, git } from "../../archon-shared/scripts/testing.mjs";
import { branchFor, resumeBranch } from "./build-start.mjs";
import { installDependencies } from "./deps.mjs";
import { undoKept } from "./kept-undo.mjs";
import { keptSubject } from "./kept.mjs";
import { installedVersion, offline, pinDep } from "./testing/deps-repo.mjs";
import { issueBranch } from "./testing/origin.mjs";

const BRANCH = "codex/3-new-lockfile";

// GitHub's copy of the issue branch pins dep 2.0.0. The checkout is on the
// base branch, which pins 1.0.0 and has it installed.
function behind(t) {
  offline(t);
  const run = issueBranch(t, BRANCH);
  pinDep(t, run.repo, "2.0.0");
  commitAll(run.repo, "Pin dep 2.0.0 (#3)");
  git(run.repo, ["push", "-q", "origin", BRANCH]);
  git(run.repo, ["switch", "-q", run.base]);
  pinDep(t, run.repo, "1.0.0");
  commitAll(run.repo, "Pin dep 1.0.0");
  git(run.repo, ["push", "-q", "origin", run.base]);
  installDependencies({ repo: run.repo });
  assert.equal(installedVersion(run.repo), "1.0.0");
  return run;
}

test("the checkout node installs the branch's dependencies", (t) => {
  const run = behind(t);
  const result = run.checkout();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).head, git(run.repo, ["rev-parse", "HEAD"]));
  assert.equal(installedVersion(run.repo), "2.0.0");
});

test("a build that resumes a branch installs its dependencies", (t) => {
  const { repo } = behind(t);
  resumeBranch(repo, { branch: BRANCH, issue: 3, keep: false });
  assert.equal(installedVersion(repo), "2.0.0");
});

// Answers `gh repo view` with `branch` as the default branch.
const defaultBranch = (name) => () => ({
  status: 0,
  stdout: JSON.stringify({ defaultBranchRef: { name } }),
  stderr: "",
});

test("a build that makes a branch installs the base's dependencies", (t) => {
  const run = behind(t);
  git(run.repo, ["switch", "-q", BRANCH]);
  installDependencies({ repo: run.repo });
  const issue = { repository: "o/r", number: 4, title: "Next", keep: false };
  const taken = branchFor(run.repo, issue, defaultBranch(run.base));
  assert.equal(taken.branch, "codex/4-next");
  assert.equal(installedVersion(run.repo), "1.0.0");
});

// A commit that an earlier stop made on the issue branch, which changed the
// lockfile: undoing it changes the lockfile back.
test("undoing a kept commit installs what the branch pins again", (t) => {
  const run = behind(t);
  git(run.repo, ["switch", "-q", BRANCH]);
  pinDep(t, run.repo, "3.0.0");
  commitAll(run.repo, keptSubject(3, "next-ticket"));
  git(run.repo, ["push", "-q", "origin", BRANCH]);
  installDependencies({ repo: run.repo });
  undoKept(run.repo, { branch: BRANCH, issue: 3 });
  assert.equal(installedVersion(run.repo), "2.0.0");
});

for (const [queue, detach] of [
  ["discovery", discoveryDetach],
  ["follow-up", followUpDetach],
]) {
  test(`the ${queue} worker installs the default branch's dependencies`, (t) => {
    const { repo } = behind(t);
    detach(repo, defaultBranch(BRANCH));
    assert.equal(installedVersion(repo), "2.0.0");
  });
}
