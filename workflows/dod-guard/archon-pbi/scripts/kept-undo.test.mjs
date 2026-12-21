// #88: a branch that an earlier queue run left a kept commit on, from before
// the edits went to a kept/ branch. A build's start undoes that commit with a
// commit on top, so the rerun redoes the cut-off task from the start of its
// step plan, and the edits stay on a pushed kept/ branch.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git } from "../../archon-shared/scripts/testing.mjs";
import { resumeBranch } from "./issue-branch.mjs";
import { keptSubject } from "./kept.mjs";
import { undoKept } from "./kept-undo.mjs";
import { keptName } from "./publish.mjs";
import { BRANCH, halfDone, planCheck } from "./testing/kept.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";

const KEPT_CLI = fileURLToPath(new URL("./kept-undo.mjs", import.meta.url));
const NOTHING = { undone: "", kept: "", note: "" };

// What an earlier queue run left: the half-done edits as a commit at the tip
// of the issue's branch, pushed.
function legacyKept(repo, owner = "next-ticket") {
  halfDone(repo);
  commitAll(repo, keptSubject(3, owner));
  git(repo, ["push", "-q", "origin", BRANCH]);
  return git(repo, ["rev-parse", "HEAD"]);
}

// pbi-step's plans node, as the workflow runs it.
function undo(repo) {
  const args = [KEPT_CLI, "undo", `--branch=${BRANCH}`, "--issue=3", `--repo=${repo}`];
  const result = spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("E3: a kept commit that an earlier run left at the branch's tip is undone and stays on a kept/ branch", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const level = onGitHub(origin, BRANCH);
  const old = legacyKept(repo);
  assert.equal(planCheck(repo, level), 1, "the stale branch fails the step plan's check");
  const out = undo(repo);
  assert.deepEqual([out.undone, out.kept], [old, keptName(3, old)]);
  assert.match(out.note, new RegExp(`is undone there and stays on ${out.kept}\\.`, "u"));
  // The plan's check holds again, and the edits are still reachable.
  assert.equal(planCheck(repo, level), 0);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(onGitHub(origin, out.kept), old);
  assert.equal(onGitHub(origin, BRANCH), git(repo, ["rev-parse", "HEAD"]));
  assert.equal(git(repo, ["rev-parse", "HEAD^"]), old);
  git(repo, ["merge-base", "--is-ancestor", old, "HEAD"]);
  // The rerun's task-1 commit goes on top, and GitHub takes it as a push.
  writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
  commitAll(repo, "fix: change a (#3)");
  git(repo, ["push", "-q", "origin", BRANCH]);
  assert.equal(onGitHub(origin, BRANCH), git(repo, ["rev-parse", "HEAD"]));
});

test("E3: two kept commits in a row are undone together, and a second call does nothing", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const level = onGitHub(origin, BRANCH);
  legacyKept(repo, "next-ticket");
  writeFileSync(join(repo, "c.txt"), "more\n");
  commitAll(repo, keptSubject(3, "fix-pr-review"));
  const newest = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["push", "-q", "origin", BRANCH]);
  const out = undo(repo);
  assert.equal(out.undone, newest);
  assert.match(out.note, /\(2 kept commits, the newest /u);
  assert.equal(planCheck(repo, level), 0);
  assert.equal(existsSync(join(repo, "c.txt")), false);
  const head = git(repo, ["rev-parse", "HEAD"]);
  assert.deepEqual(undo(repo), NOTHING);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), head);
});

test("Keeps: a branch whose task commits are complete resumes as it does now", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  legacyKept(repo);
  // A rerun of the old queue built task-1 on top of the kept edits, so they
  // are part of finished work now.
  const task = commitFile(repo, "d.txt", "fix: finish task-1 (#3)");
  git(repo, ["push", "-q", "origin", BRANCH]);
  assert.deepEqual(undo(repo), NOTHING);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), task);
  assert.equal(onGitHub(origin, BRANCH), task);
  assert.equal(git(origin, ["branch", "--list", "kept/*"]), "");
});

test("Keeps: a branch that ends in no kept commit is left as it is, with no call to GitHub", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const head = git(repo, ["rev-parse", "HEAD"]);
  const gone = join(repo, "..", "no-origin.git");
  git(repo, ["remote", "set-url", "origin", gone]);
  assert.deepEqual(undoKept(repo, { branch: BRANCH, issue: 3 }), NOTHING);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), head);
  assert.equal(onGitHub(origin, BRANCH), head);
});

test("Keeps: a kept commit is looked for on the issue's own branch only", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const old = legacyKept(repo);
  git(repo, ["switch", "-q", "--detach"]);
  const out = undoKept(repo, { branch: BRANCH, issue: 3 });
  assert.equal(out.undone, "");
  assert.match(out.note, /because the checkout is on a detached HEAD, not codex\/3-fix-the-queue\.$/u);
  assert.equal(git(origin, ["branch", "--list", "kept/*"]), "");
  assert.equal(git(repo, ["rev-parse", "HEAD"]), old);
});

// The plain build starts with `keep`, the test-first build without it.
for (const keep of [true, false]) {
  test(`E3: a spec build's start undoes a kept commit on its branch (keep ${keep})`, (t) => {
    const { repo, origin, base } = issueBranch(t, BRANCH);
    const level = onGitHub(origin, BRANCH);
    const old = legacyKept(repo);
    git(repo, ["switch", "-q", base]);
    const note = resumeBranch(repo, { branch: BRANCH, issue: 3, keep });
    assert.match(note, new RegExp(`is undone there and stays on ${keptName(3, old)}\\.`, "u"));
    assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
    assert.equal(git(repo, ["status", "--porcelain"]), "");
    assert.equal(planCheck(repo, level), 0);
    assert.equal(onGitHub(origin, keptName(3, old)), old);
    assert.equal(onGitHub(origin, BRANCH), git(repo, ["rev-parse", "HEAD"]));
  });
}

test("Keeps: a spec build's start on a branch with no kept commit says nothing about one", (t) => {
  const { repo, origin, base } = issueBranch(t, BRANCH);
  const head = commitFile(repo, "task.txt", "fix: task-1 (#3)");
  git(repo, ["push", "-q", "origin", BRANCH]);
  git(repo, ["switch", "-q", base]);
  assert.equal(resumeBranch(repo, { branch: BRANCH, issue: 3, keep: true }), "");
  assert.equal(git(repo, ["rev-parse", "HEAD"]), head);
  assert.equal(onGitHub(origin, BRANCH), head);
});
