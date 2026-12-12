// #88: an edit that a commit of the issue's repository cannot hold, one inside
// a nested repository or inside a submodule, stays in the checkout. Then
// keepLeftovers throws and names it, because a stop reported as saved while
// its edits still sit in the checkout would only fail the next build's start.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  addAssets,
  commitAll,
  git,
} from "../../archon-shared/scripts/testing.mjs";
import { keepLeftovers } from "./kept.mjs";
import { BRANCH, halfDone } from "./testing/kept.mjs";
import { issueBranch, onGitHub } from "./testing/origin.mjs";

const SAVED = /commit ([0-9a-f]{40}) on (kept\/3-[0-9a-f]{12}) holds/u;

// The error that keeping the checkout's edits throws.
function stopError(repo) {
  try {
    keepLeftovers(repo, { issue: 3, owner: "next-ticket" });
  } catch (error) {
    return error;
  }
  return assert.fail("keepLeftovers returned with the checkout still dirty");
}

// A repository inside the checkout, with a commit, as a stage's `git init`
// leaves one.
function nestedRepo(repo) {
  const nested = join(repo, "nested");
  mkdirSync(nested);
  git(nested, ["init", "-q"]);
  git(nested, ["config", "user.name", "t"]);
  git(nested, ["config", "user.email", "t@example.invalid"]);
  writeFileSync(join(nested, "n.txt"), "inner\n");
  commitAll(nested);
  return nested;
}

// The error's own words say where the edits that could be saved went.
function savedOn(origin, error) {
  const [, sha, branch] = SAVED.exec(error.message) ?? assert.fail(error);
  assert.equal(onGitHub(origin, branch), sha);
  return sha;
}

test("Keeps: a nested repository stays, and the stop says so", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const nested = nestedRepo(repo);
  halfDone(repo);
  const error = stopError(repo);
  assert.match(error.message, /still shows \?\? nested\//u);
  const sha = savedOn(origin, error);
  assert.equal(git(origin, ["show", `${sha}:a.txt`]), "half done");
  assert.equal(readFileSync(join(nested, "n.txt"), "utf8"), "inner\n");
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "one\n");
});

test("Keeps: an edit inside a submodule stays, and the stop says so", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  addAssets(t, repo);
  git(repo, ["push", "-q", "origin", BRANCH]);
  const level = git(repo, ["rev-parse", "HEAD"]);
  const edited = join(repo, "Assets", "a.txt");
  writeFileSync(edited, "edited in place\n");
  const error = stopError(repo);
  assert.match(error.message, /still shows M Assets/u);
  const sha = savedOn(origin, error);
  assert.equal(git(origin, ["rev-parse", `${sha}^`]), level);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), level);
  assert.equal(readFileSync(edited, "utf8"), "edited in place\n");
});
