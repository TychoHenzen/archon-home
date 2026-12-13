// #88: the half-done edits of a stage that stopped never reach the issue's
// branch. They go to a pushed kept/ branch, so a rerun redoes the cut-off task
// from the start of its step plan instead of reporting a plan defect for a
// plan that is correct (CardCleaner #538).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addAssets, commitAll, git, moveAssets } from "../../archon-shared/scripts/testing.mjs";
import { keepLeftovers, keptSubject } from "./kept.mjs";
import { keptName } from "./publish.mjs";
import { BRANCH, halfDone, planCheck } from "./testing/kept.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";
import { blockedBuild, limitedBuild } from "./testing/settle.mjs";

test("E2: the edits go to a kept/ branch that the stop report names, and the issue's branch stays put", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const level = onGitHub(origin, BRANCH);
  halfDone(repo);
  const settled = blockedBuild(t, BRANCH)(repo);
  const named = /saved them as commit ([0-9a-f]{7}) on branch (kept\/3-[0-9a-f]{12})\./u.exec(settled.blocked);
  assert.ok(named, settled.blocked);
  const kept = onGitHub(origin, named[2]);
  assert.equal(kept.slice(0, 7), named[1]);
  assert.equal(named[2], keptName(3, kept));
  assert.equal(git(origin, ["show", `${kept}:a.txt`]), "half done");
  assert.equal(git(origin, ["show", `${kept}:b.txt`]), "half done");
  assert.equal(git(origin, ["rev-parse", `${kept}^`]), level);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), level);
  assert.equal(onGitHub(origin, BRANCH), level);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["branch", "--list", "kept/*"]), "");
});

test("E1: a rerun after a stop at the provider's limit finds its step plan true and commits task-1", (t) => {
  const { repo, origin, base } = issueBranch(t, BRANCH);
  const level = onGitHub(origin, BRANCH);
  halfDone(repo);
  const settled = limitedBuild(t, BRANCH)(repo);
  assert.equal(settled.parked, false);
  const pattern = new RegExp(`; its leftovers are kept as ([0-9a-f]{40}) on (kept/3-[0-9a-f]{12})$`, "u");
  const named = pattern.exec(settled.waiting);
  assert.ok(named, settled.waiting);
  assert.equal(onGitHub(origin, named[2]), named[1]);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  // The rerun: the plan's own check holds, and the task ends in its commit.
  assert.equal(planCheck(repo, level), 0);
  writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
  writeFileSync(join(repo, "b.txt"), "two\n");
  commitAll(repo, "fix: change a and b (#3)");
  assert.equal(git(repo, ["rev-parse", "HEAD^"]), level);
  assert.equal(git(repo, ["rev-list", "--count", `${base}..HEAD`]), "1");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "fix: change a and b (#3)");
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "one\ntwo\n");
});

test("Keeps: a deleted file and an edited one both come back, and both are in the kept commit", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const level = commitFile(repo, "gone.txt", "Add gone.txt (#3)");
  git(repo, ["push", "-q", "origin", BRANCH]);
  rmSync(join(repo, "gone.txt"));
  halfDone(repo);
  const kept = keepLeftovers(repo, { issue: 3, owner: "next-ticket" });
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(readFileSync(join(repo, "gone.txt"), "utf8"), "gone.txt\n");
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "one\n");
  assert.equal(existsSync(join(repo, "b.txt")), false);
  assert.equal(onGitHub(origin, kept.branch), kept.sha);
  assert.equal(git(origin, ["show", `${kept.sha}:b.txt`]), "half done");
  assert.equal(git(origin, ["ls-tree", "--name-only", kept.sha, "gone.txt"]), "");
  assert.equal(git(origin, ["rev-parse", `${kept.sha}^`]), level);
  assert.equal(git(repo, ["log", "-1", "--format=%s", kept.sha]), keptSubject(3, "next-ticket"));
});

// fix-pr-review's stop: the merge of the base conflicts, and the checkout
// holds the merge's state with the conflict markers in a.txt.
test("Keeps: a merge that stopped on a conflict is kept with its markers, and the merge state goes", (t) => {
  const { repo, origin, base } = issueBranch(t, BRANCH);
  writeFileSync(join(repo, "a.txt"), "branch\n");
  commitAll(repo, "Change a on the branch (#3)");
  const level = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["push", "-q", "origin", BRANCH]);
  git(repo, ["switch", "-q", base]);
  writeFileSync(join(repo, "a.txt"), "base\n");
  commitAll(repo, "Change a on the base");
  git(repo, ["switch", "-q", BRANCH]);
  const merge = spawnSync("git", ["merge", base], { cwd: repo, encoding: "utf8" });
  assert.equal(merge.status, 1, merge.stdout);
  const kept = keepLeftovers(repo, { issue: 3, owner: "fix-pr-review" });
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(repo, ".git", "MERGE_HEAD")), false);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "branch\n");
  assert.equal(git(repo, ["rev-parse", "HEAD"]), level);
  assert.match(git(origin, ["show", `${kept.sha}:a.txt`]), /^<<<<<<< /u);
});

// A stage that moved the Assets submodule to a new commit left the checkout
// looking changed. The kept commit records the new commit, and the checkout
// goes back to the one the branch records, as every script that moves HEAD
// must leave it (archon-shared submodules.mjs).
test("Keeps: a submodule the stage moved is kept at its new commit, and the checkout is put back", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const assets = addAssets(t, repo);
  git(repo, ["push", "-q", "origin", BRANCH]);
  const recorded = git(join(repo, "Assets"), ["rev-parse", "HEAD"]);
  const moved = moveAssets(repo, assets, "two\n");
  writeFileSync(join(repo, "b.txt"), "half done\n");
  const kept = keepLeftovers(repo, { issue: 3, owner: "next-ticket" });
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(join(repo, "Assets"), ["rev-parse", "HEAD"]), recorded);
  assert.equal(git(origin, ["ls-tree", kept.sha, "Assets"]).split(/\s+/u)[2], moved);
});

test("Keeps: a stop's edits are never discarded when GitHub cannot take them", (t) => {
  const { repo } = issueBranch(t, BRANCH);
  halfDone(repo);
  git(repo, ["remote", "set-url", "origin", join(repo, "..", "no-origin.git")]);
  assert.throws(() => keepLeftovers(repo, { issue: 3, owner: "next-ticket" }), /the edits are still in the checkout/u);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "half done\n");
  assert.equal(readFileSync(join(repo, "b.txt"), "utf8"), "half done\n");
  const local = git(repo, ["branch", "--list", "kept/*"]);
  assert.match(local, /kept\/3-[0-9a-f]{12}/u);
});
