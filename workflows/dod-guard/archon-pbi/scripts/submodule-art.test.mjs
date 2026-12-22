// New art in a submodule such as write-off's Assets reaches the art
// repository before the branch that records it reaches GitHub (#254), for the
// scripts' own publish and for a session's own `git push`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addArt, commitAll, commitArt, git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { branchFor } from "./issue-branch.mjs";
import { publishBranch } from "./publish.mjs";
import { pushed } from "./build-start.mjs";
import { onGitHub, issueBranch } from "./testing/origin.mjs";

const BRANCH = "codex/3-new-art";

// The game repository on its issue branch with an `Assets` submodule, whose
// art repository is a bare one. `commitWithArt()` makes a commit in Assets
// that only this checkout holds, and a game commit that records it.
function game(t) {
  const run = issueBranch(t, BRANCH);
  const art = addArt(t, run.repo);
  git(run.repo, ["push", "-q", "origin", BRANCH]);
  const before = onGitHub(run.origin, BRANCH);
  const commitWithArt = (text = "two\n") => {
    const sha = commitArt(run.repo, text);
    commitAll(run.repo, "Add the crew chair (#3)");
    return sha;
  };
  return { ...run, ...art, before, commitWithArt };
}

const artMain = (art, main) => onGitHub(art, `refs/heads/${main}`);

// An art repository that refuses every push, as one the login cannot write to does.
function refuseWrites(art) {
  const hook = join(art, "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\necho 'no write access for this login' >&2\nexit 1\n");
  chmodSync(hook, 0o755);
}

const publish = (repo) => publishBranch(repo, { branch: BRANCH, issue: 3 });

test("E1: the art goes to art main before the game branch, and a fresh clone checks out its art", (t) => {
  const run = game(t);
  const art = run.commitWithArt();
  const head = git(run.repo, ["rev-parse", "HEAD"]);
  assert.equal(publish(run.repo).pushed, 1);
  assert.equal(artMain(run.art, run.main), art);
  assert.equal(onGitHub(run.origin, BRANCH), head);
  const clone = join(scratch(t, "fresh-"), "clone");
  git(run.repo, ["clone", "-q", "--branch", BRANCH, run.origin, clone]);
  git(clone, ["submodule", "update", "--init", "-q"]);
  assert.equal(git(join(clone, "Assets"), ["rev-parse", "HEAD"]), art);
});

test("E1: art the art repository already holds gets no extra push", (t) => {
  const run = game(t);
  const art = run.commitWithArt();
  git(join(run.repo, "Assets"), ["push", "-q", "origin", `${art}:refs/heads/${run.main}`]);
  refuseWrites(run.art);
  assert.equal(publish(run.repo).pushed, 1);
  assert.equal(artMain(run.art, run.main), art);
});

test("E1: a build that pushes its own head sends the art first", (t) => {
  const run = game(t);
  const art = run.commitWithArt();
  assert.equal(pushed(run.repo, BRANCH), git(run.repo, ["rev-parse", "HEAD"]));
  assert.equal(artMain(run.art, run.main), art);
});

// Whatever the art repository refuses, the game branch stays where GitHub had it.
function stopsBeforeTheGameBranch(run, art) {
  assert.throws(
    () => publish(run.repo),
    (error) => error.message.includes("Assets") && error.message.includes(art),
  );
  assert.equal(onGitHub(run.origin, BRANCH), run.before);
}

test("E2: an art repository the login cannot write to stops the publish", (t) => {
  const run = game(t);
  const art = run.commitWithArt();
  refuseWrites(run.art);
  stopsBeforeTheGameBranch(run, art);
  assert.equal(artMain(run.art, run.main), onGitHub(run.art, "HEAD"));
});

test("E2: an art main that gained a commit stops the publish, and nothing is rewritten", (t) => {
  const run = game(t);
  const art = run.commitWithArt();
  writeFileSync(join(run.seed, "b.txt"), "other\n");
  commitAll(run.seed, "Someone else's art");
  git(run.seed, ["push", "-q", "origin", run.main]);
  const theirs = git(run.seed, ["rev-parse", "HEAD"]);
  stopsBeforeTheGameBranch(run, art);
  assert.equal(artMain(run.art, run.main), theirs);
});

// The workflow prepares a build's worktree with branchFor, and the session then pushes with plain git.
function prepared(t) {
  const run = game(t);
  branchFor(run.repo, { number: 3, title: "New art", keep: false, base: run.base });
  return run;
}

const plainPush = (repo) => spawnSync("git", ["push", "-q", "origin", BRANCH], { cwd: repo, encoding: "utf8" });

test("E3: a session's own git push carries the art along", (t) => {
  const run = prepared(t);
  const art = run.commitWithArt();
  const result = plainPush(run.repo);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(artMain(run.art, run.main), art);
  assert.equal(onGitHub(run.origin, BRANCH), git(run.repo, ["rev-parse", "HEAD"]));
});

test("E3: a session's own git push stops when the art is refused, and says which art", (t) => {
  const run = prepared(t);
  const art = run.commitWithArt();
  refuseWrites(run.art);
  const result = plainPush(run.repo);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Assets/u);
  assert.ok(result.stderr.includes(art), result.stderr);
  assert.equal(onGitHub(run.origin, BRANCH), run.before);
});

test("E3: preparing the worktree again keeps the push guarded, and a worktree never prepared pushes as before", (t) => {
  const run = prepared(t);
  branchFor(run.repo, { number: 3, title: "New art", keep: false, base: run.base });
  const art = run.commitWithArt();
  refuseWrites(run.art);
  assert.notEqual(plainPush(run.repo).status, 0);
  rmSync(join(git(run.repo, ["rev-parse", "--absolute-git-dir"]), "archon-art-guard"));
  assert.equal(plainPush(run.repo).status, 0);
  assert.notEqual(artMain(run.art, run.main), art);
});

test("Keeps: a repository without submodules gets no hook and publishes as before", (t) => {
  const run = issueBranch(t, BRANCH);
  const note = branchFor(run.repo, { number: 3, title: "New art", keep: false, base: run.base }).note;
  assert.equal(note, "");
  const hook = join(run.repo, ".git", "hooks", "pre-push");
  assert.equal(existsSync(hook), false);
});

test("Keeps: a repository with its own pre-push hook keeps it, and the note says the push is unchecked", (t) => {
  const run = game(t);
  const hook = join(run.repo, ".git", "hooks", "pre-push");
  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  const { note } = branchFor(run.repo, { number: 3, title: "New art", keep: false, base: run.base });
  assert.match(note, /pre-push hook .* is not the workflow's/u);
  assert.equal(existsSync(join(git(run.repo, ["rev-parse", "--absolute-git-dir"]), "archon-art-guard")), false);
});
