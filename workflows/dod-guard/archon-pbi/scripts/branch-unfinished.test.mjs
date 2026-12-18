// #206: a run that Archon resumes after its process died finds what its own
// unfinished step left in the checkout. The switch to the pull request's
// branch saves it on a kept/ branch and goes on. Anything else in the
// checkout still refuses the switch, in a sentence the hold can show whole.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git } from "../../archon-shared/scripts/testing.mjs";
import { beginStep, endStep } from "./open-step.mjs";
import { keptName } from "./publish.mjs";
import { issueBranch, onGitHub } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";
const COUNT = 60;
const nameOf = (index) => `smoke-${String(index).padStart(2, "0")}.cs`;
const writeAll = (repo) => {
  for (let index = 0; index < COUNT; index += 1) {
    writeFileSync(join(repo, nameOf(index)), `file ${index}\n`);
  }
};
const lines = (text) => text.split("\n").filter(Boolean);

// What a conflict triage leaves when it dies: the base merged into the branch,
// staged, with the merge still open.
function stagedMerge(repo, base) {
  git(repo, ["switch", "-q", base]);
  writeAll(repo);
  commitAll(repo, "Change 60 files on the base");
  git(repo, ["switch", "-q", BRANCH]);
  git(repo, ["merge", "-q", "--no-commit", "--no-ff", base]);
}

test("E1: a resumed run saves its cut-off triage's staged merge on a kept/ branch and switches", (t) => {
  const { repo, origin, base, switched } = issueBranch(t, BRANCH);
  const level = onGitHub(origin, BRANCH);
  switched();
  stagedMerge(repo, base);
  assert.equal(lines(git(repo, ["status", "--porcelain"])).length, COUNT);
  const out = switched();
  const { sha, branch, files, owner } = out.interrupted;
  assert.deepEqual([files, owner, branch], [COUNT, "conflict-triage", keptName(3, sha)]);
  assert.equal(onGitHub(origin, branch), sha);
  assert.equal(git(origin, ["rev-parse", `${sha}^`]), level);
  assert.equal(lines(git(origin, ["diff", "--name-only", level, sha])).length, COUNT);
  assert.ok(out.note.includes(branch) && out.note.includes(sha), out.note);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(repo, ".git", "MERGE_HEAD")), false);
  assert.deepEqual([git(repo, ["rev-parse", "HEAD"]), onGitHub(origin, BRANCH)], [level, level]);
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
  assert.equal(git(repo, ["branch", "--list", "kept/*"]), "");
});

test("E2: a refused switch says in a sentence how many files the checkout held, and names the first few", (t) => {
  const { repo, base, checkout } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  writeAll(repo);
  const result = checkout();
  assert.equal(result.status, 2);
  const first = [0, 1, 2, 3, 4].map(nameOf).join(", ");
  const left = "no step of this run left them, so the switch was refused and every file stays as it was";
  const held = `The checkout held ${COUNT} changed files before the switch to ${BRANCH}`;
  const sentence = `${held}, and ${left}: ${first} and 55 more.`;
  assert.equal(result.stderr.trim(), `branch.mjs: ${sentence}`);
  assert.equal(lines(git(repo, ["status", "--porcelain"])).length, COUNT);
  assert.equal(git(repo, ["branch", "--show-current"]), base);
});

// Each case dirties the checkout once the run has no unfinished step on this
// issue, as anything but such a step would. A fresh run, which has no record
// at all, is E2's.
const OTHERS = [
  ["a step that settled", (dir) => endStep(dir)],
  ["an unfinished step of another issue", (dir) => beginStep(dir, { issue: 9, owner: "fix-pr-review", branch: "x" })],
];

for (const [who, prepare] of OTHERS) {
  test(`Keeps: a path that ${who} left is refused and stays where it was`, (t) => {
    const { repo, origin, dir, switched, checkout } = issueBranch(t, BRANCH);
    switched();
    prepare(dir);
    writeFileSync(join(repo, "stray.txt"), "mine\n");
    const result = checkout();
    assert.equal(result.status, 2);
    assert.match(result.stderr, /The checkout held 1 changed file before the switch to codex\/3-fix-the-queue/u);
    assert.equal(readFileSync(join(repo, "stray.txt"), "utf8"), "mine\n");
    assert.equal(git(origin, ["branch", "--list", "kept/*"]), "");
  });
}

test("Keeps: a step's save that GitHub cannot take leaves every file in the checkout", (t) => {
  const { repo, switched, checkout } = issueBranch(t, BRANCH);
  switched();
  writeAll(repo);
  git(repo, ["remote", "set-url", "origin", join(repo, "..", "no-origin.git")]);
  const result = checkout();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /the edits are still in the checkout/u);
  assert.equal(lines(git(repo, ["status", "--porcelain"])).length, COUNT);
});
