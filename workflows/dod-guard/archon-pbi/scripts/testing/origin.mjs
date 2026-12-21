// A checkout on an issue's branch, and "GitHub" as a bare repository that
// refuses every update that is not a fast-forward, so a force-push anywhere
// fails the test (#111).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  commitAll,
  git,
  initRepo,
  scratch,
} from "../../../archon-shared/scripts/testing.mjs";

const BRANCH_CLI = fileURLToPath(new URL("../branch.mjs", import.meta.url));

// Commits a new file in `repo` and returns the commit.
export function commitFile(repo, name, message = `Add ${name} (#3)`) {
  writeFileSync(join(repo, name), `${name}\n`);
  commitAll(repo, message);
  return git(repo, ["rev-parse", "HEAD"]);
}

export const onGitHub = (origin, ref) =>
  git(origin, ["rev-parse", "--verify", "-q", ref]);

// A commit that reaches GitHub's copy of `branch` from somewhere else, as
// when GitHub merges the base into it. Returns that commit.
function moveOnGitHub(t, origin, branch) {
  const other = scratch(t, "origin-other-");
  git(other, ["clone", "-q", "--branch", branch, origin, "."]);
  git(other, ["config", "user.name", "t"]);
  git(other, ["config", "user.email", "t@example.invalid"]);
  const sha = commitFile(other, "base.txt", "Merge main into the branch");
  git(other, ["push", "-q", "origin", branch]);
  return sha;
}

// pbi-step's checkout node, run as the workflow runs it. `dir` is the run's
// pbi folder, where the node records the step it begins (open-step.mjs).
function checkout(repo, { branch, dir }) {
  const args = [BRANCH_CLI, "checkout", `--branch=${branch}`, "--owner=conflict-triage"];
  args.push("--issue=3", `--dir=${dir}`, `--repo=${repo}`);
  return spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8" });
}

// A checkout on `branch`, which GitHub holds level with the base branch.
// `moveOnGitHub()` commits to GitHub's copy from elsewhere, `checkout()`
// switches to the branch, and `switched()` does too and returns its output.
// `dir` is the run's own folder, which every switch of the test shares, as
// the steps of one run do.
export function issueBranch(t, branch) {
  const holder = scratch(t, "origin-");
  const origin = join(holder, "origin.git");
  git(holder, ["init", "-q", "--bare", "origin.git"]);
  git(origin, ["config", "receive.denyNonFastForwards", "true"]);
  const repo = initRepo(t, "origin-repo-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  const base = git(repo, ["branch", "--show-current"]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "-u", "origin", base]);
  git(repo, ["switch", "-q", "-c", branch]);
  git(repo, ["push", "-q", "-u", "origin", branch]);
  const dir = scratch(t, "origin-run-");
  const switched = () => {
    const result = checkout(repo, { branch, dir });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return {
    repo,
    origin,
    base,
    dir,
    moveOnGitHub: () => moveOnGitHub(t, origin, branch),
    checkout: () => checkout(repo, { branch, dir }),
    switched,
  };
}
