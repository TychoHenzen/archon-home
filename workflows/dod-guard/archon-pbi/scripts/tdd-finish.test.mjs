// #137: the test-first build's finish step never discards. A queue never
// discards a stage's work (pbi-settle.mjs keepWork), so a stop at the last step
// leaves the checkout as it is, and settle keeps the uncommitted paths on a
// kept/ branch and publishes the commits, as it does after the plain build
// (#88). Before this, finish reset the checkout to GitHub's copy of the branch
// and settle then found nothing to keep.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { keptName } from "./publish.mjs";
import { BRANCH } from "./testing/kept.mjs";
import { onGitHub } from "./testing/origin.mjs";
import { finishedTestFirst } from "./testing/settle.mjs";
import { builtCommit, covered, finish } from "./testing/tdd-finish.mjs";

// The settle report names the commit and the kept branch that hold the paths.
const SAVED =
  /saved them as commit ([0-9a-f]{7}) on branch (kept\/3-[0-9a-f]{12})\./u;

const E1_TITLE =
  "E1: an uncommitted file at the end is on the kept branch the report " +
  "names, and the checkout is clean";
const E2_TITLE =
  "E2: a failed push at the end leaves the built commit on the issue's " +
  "branch, and settle sends it to GitHub";

test(E1_TITLE, (t) => {
  const run = covered(t);
  const level = onGitHub(run.origin, BRANCH);
  writeFileSync(join(run.repo, "notes.txt"), "half done\n");
  const out = finish(run);
  assert.equal(out.outcome, "blocked");
  assert.equal(out.blocked, "#3's build left uncommitted paths: notes.txt.");
  const settled = finishedTestFirst(t, BRANCH, out)(run.repo);
  const named = SAVED.exec(settled.blocked);
  assert.ok(named, settled.blocked);
  const kept = onGitHub(run.origin, named[2]);
  assert.equal(kept.slice(0, 7), named[1]);
  assert.equal(named[2], keptName(3, kept));
  assert.equal(git(run.origin, ["show", `${kept}:notes.txt`]), "half done");
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(run.repo, "notes.txt")), false);
  assert.equal(onGitHub(run.origin, BRANCH), level);
  assert.equal(git(run.repo, ["rev-parse", BRANCH]), level);
  const tree = git(run.origin, ["ls-tree", "-r", "--name-only", BRANCH]);
  assert.doesNotMatch(tree, /notes\.txt/u);
});

test(E2_TITLE, (t) => {
  const run = covered(t);
  const built = builtCommit(run);
  // GitHub is unreachable for pushes only, so the finish step's own push fails.
  const unreachable = join(run.dir, "no-such-origin.git");
  git(run.repo, ["config", "remote.origin.pushurl", unreachable]);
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
  const built = builtCommit(run);
  assert.notEqual(onGitHub(run.origin, BRANCH), built);
  const out = finish(run);
  assert.equal(out.outcome, "ready", out.blocked);
  const short = built.slice(0, 8);
  assert.equal(
    out.summary,
    `${BRANCH} is pushed at ${short} with every example covered.`,
  );
  assert.equal(onGitHub(run.origin, BRANCH), built);
});
