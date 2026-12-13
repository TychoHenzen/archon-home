// #137: the test-first build's finish step never discards. A queue never
// discards a stage's work (pbi.mjs keepWork), so a stop at the last step
// leaves the checkout as it is, and settle keeps the uncommitted paths on a
// kept/ branch and publishes the commits, as it does after the plain build
// (#88). Before this, finish reset the checkout to GitHub's copy of the branch
// and settle then found nothing to keep.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { keptName } from "./publish.mjs";
import { newState } from "./tdd.mjs";
import { BRANCH } from "./testing/kept.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";
import { finishedTestFirst } from "./testing/settle.mjs";

const CLI = fileURLToPath(new URL("./tdd-cli.mjs", import.meta.url));

// A checkout on the issue's branch, which GitHub holds level with the base,
// and the state folder of a build whose only example is covered.
function covered(t) {
  const { repo, origin, base } = issueBranch(t, BRANCH);
  const dir = scratch(t, "tdd-finish-state-");
  const examples = [{ id: "E1", name: "a file is kept" }];
  const state = newState({ issue: 3, repository: "o/r", branch: BRANCH, base, examples, done: new Set(["E1"]) });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { repo, origin, dir };
}

// The workflow's finish node.
function finish({ repo, dir }) {
  const result = spawnSync(process.execPath, [CLI, "finish", `--dir=${dir}`, `--repo=${repo}`], { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("E1: an uncommitted file at the end is on the kept branch the report names, and the checkout is clean", (t) => {
  const run = covered(t);
  const level = onGitHub(run.origin, BRANCH);
  writeFileSync(join(run.repo, "notes.txt"), "half done\n");
  const out = finish(run);
  assert.equal(out.outcome, "blocked");
  assert.equal(out.blocked, "#3's build left uncommitted paths: notes.txt.");
  const settled = finishedTestFirst(t, BRANCH, out)(run.repo);
  const named = /saved them as commit ([0-9a-f]{7}) on branch (kept\/3-[0-9a-f]{12})\./u.exec(settled.blocked);
  assert.ok(named, settled.blocked);
  const kept = onGitHub(run.origin, named[2]);
  assert.equal(kept.slice(0, 7), named[1]);
  assert.equal(named[2], keptName(3, kept));
  assert.equal(git(run.origin, ["show", `${kept}:notes.txt`]), "half done");
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(run.repo, "notes.txt")), false);
  assert.equal(onGitHub(run.origin, BRANCH), level);
  assert.equal(git(run.repo, ["rev-parse", BRANCH]), level);
  assert.doesNotMatch(git(run.origin, ["ls-tree", "-r", "--name-only", BRANCH]), /notes\.txt/u);
});

test("E2: a failed push at the end leaves the built commit on the issue's branch, and settle sends it to GitHub", (t) => {
  const run = covered(t);
  const built = commitFile(run.repo, "built.txt", "Pass E1 case 1 (#3)\n\nCycle: E1");
  // GitHub is unreachable for pushes only, so the finish step's own push fails.
  git(run.repo, ["config", "remote.origin.pushurl", join(run.dir, "no-such-origin.git")]);
  const out = finish(run);
  assert.equal(out.outcome, "blocked");
  assert.match(out.blocked, /^#3's build could not finish: /u);
  assert.equal(git(run.repo, ["rev-parse", BRANCH]), built);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), built);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  // GitHub is reachable again at settle, which publishes the branch.
  git(run.repo, ["config", "--unset", "remote.origin.pushurl"]);
  finishedTestFirst(t, BRANCH, out)(run.repo);
  assert.equal(onGitHub(run.origin, BRANCH), built);
});

test("Keeps: a clean finish pushes the branch and reports ready", (t) => {
  const run = covered(t);
  const built = commitFile(run.repo, "built.txt", "Pass E1 case 1 (#3)\n\nCycle: E1");
  assert.notEqual(onGitHub(run.origin, BRANCH), built);
  const out = finish(run);
  assert.equal(out.outcome, "ready", out.blocked);
  assert.equal(out.summary, `${BRANCH} is pushed at ${built.slice(0, 8)} with every example covered.`);
  assert.equal(onGitHub(run.origin, BRANCH), built);
});
