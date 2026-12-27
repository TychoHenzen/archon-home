// What the tests of the scripts that move a checkout to another branch share:
// an issue branch pinning another version of a dependency than the checkout
// has installed, and GitHub's answer naming the default branch.
import assert from "node:assert/strict";
import { commitAll, git } from "../../../archon-shared/scripts/testing.mjs";
import { installDependencies } from "../deps.mjs";
import { installedVersion, offline, pinDep } from "./deps-lockfiles.mjs";
import { issueBranch } from "./origin.mjs";

// GitHub's copy of `branch` pins dep 2.0.0, after `change` has had its way
// with that commit's tree. The checkout is on the base branch, which pins
// 1.0.0 and has it installed.
export function behind(t, branch, change = () => {}) {
  offline(t);
  const run = issueBranch(t, branch);
  pinDep(t, run.repo, { dep: "2.0.0" });
  change(run.repo);
  commitAll(run.repo, "Pin dep 2.0.0 (#3)");
  git(run.repo, ["push", "-q", "origin", branch]);
  git(run.repo, ["switch", "-q", run.base]);
  pinDep(t, run.repo, { dep: "1.0.0" });
  commitAll(run.repo, "Pin dep 1.0.0");
  git(run.repo, ["push", "-q", "origin", run.base]);
  installDependencies({ repo: run.repo });
  assert.equal(installedVersion(run.repo), "1.0.0");
  return run;
}

// Answers `gh repo view` with `name` as the default branch.
export const defaultBranch = (name) => () => ({
  status: 0,
  stdout: JSON.stringify({ defaultBranchRef: { name } }),
  stderr: "",
});

export const WORKER = "archon/task-pbi-discovery-work-12345678";

export function startWorkerAtCommonBase(repo, branch) {
  const base = git(repo, ["merge-base", "HEAD", branch]);
  git(repo, ["switch", "-q", "-c", WORKER, base]);
}
