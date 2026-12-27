// What a script that moves a run's checkout does when the install after the
// move fails. npm's own failure is a note, so a stage still starts on a
// branch that does not install. Anything else stops the script, and the error
// still names the kept/ branch that took the work it saved first.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { prepareAtBase } from "./detach.mjs";
import { branchFor, resumeBranch } from "./issue-branch.mjs";
import { undoKept } from "./kept-undo.mjs";
import { keptSubject } from "./kept.mjs";
import { behind, defaultBranch, startWorkerAtCommonBase } from "./testing/moves.mjs";
import { commitFile } from "./testing/origin.mjs";

const BRANCH = "codex/3-does-not-install";
const FAILS = "node -e process.exit(1)";
const STRAYS = "node vendor/stray.js";
const NOTE = /npm ci failed \(exit code 1\).* node_modules was removed\./u;

// The issue branch's `postinstall` is added after its lockfile is made,
// because making the lockfile runs the script too.
const addPostinstall = (postinstall) => (repo) => {
  const file = join(repo, "package.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...manifest, scripts: { postinstall } }));
  mkdirSync(join(repo, "vendor"), { recursive: true });
  writeFileSync(join(repo, "vendor", "stray.js"), 'require("node:fs").writeFileSync("dist.js", "");\n');
};

const hasModules = (repo) => existsSync(join(repo, "node_modules"));

test("the checkout node reaches a branch that does not install, without node_modules", (t) => {
  const run = behind(t, BRANCH, addPostinstall(FAILS));
  const result = run.checkout();
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).note, NOTE);
  assert.equal(git(run.repo, ["branch", "--show-current"]), BRANCH);
  assert.equal(hasModules(run.repo), false);
});

test("a build resumes and makes branches that do not install", (t) => {
  const { repo } = behind(t, BRANCH, addPostinstall(FAILS));
  assert.match(resumeBranch(repo, { branch: BRANCH, issue: 3, keep: false }), NOTE);
  assert.equal(hasModules(repo), false);
  const taken = branchFor(repo, { number: 4, title: "Next", keep: false, base: BRANCH });
  assert.match(taken.note, NOTE);
});

test("the workers read a default branch that does not install", (t) => {
  const { repo } = behind(t, BRANCH, addPostinstall(FAILS));
  startWorkerAtCommonBase(repo, BRANCH);
  assert.match(prepareAtBase(repo, defaultBranch(BRANCH)).note, NOTE);
  assert.equal(hasModules(repo), false);
});

function keptAtTipOfBranch(run) {
  git(run.repo, ["switch", "-q", BRANCH]);
  commitFile(run.repo, "half.txt", keptSubject(3, "next-ticket"));
  git(run.repo, ["push", "-q", "origin", BRANCH]);
}

test("undoing a kept commit on a branch that does not install says both", (t) => {
  const run = behind(t, BRANCH, addPostinstall(FAILS));
  keptAtTipOfBranch(run);
  const { note } = undoKept(run.repo, { branch: BRANCH, issue: 3 });
  assert.match(note, /stays on kept\/3-/u);
  assert.match(note, NOTE);
});

// A local commit on the issue branch that GitHub's copy cannot take.
function leftBehind(t, run) {
  run.moveOnGitHub();
  git(run.repo, ["switch", "-q", BRANCH]);
  commitFile(run.repo, "mine.txt");
  git(run.repo, ["switch", "-q", run.base]);
}

const STOPPED_AFTER_KEEPING = /dist\.js.* are kept as .* on kept\/3-/su;

test("a checkout that the install stops still names the kept branch", (t) => {
  const run = behind(t, BRANCH, addPostinstall(STRAYS));
  leftBehind(t, run);
  const result = run.checkout();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, STOPPED_AFTER_KEEPING);
});

test("a resumed build that the install stops still names the kept branch", (t) => {
  const run = behind(t, BRANCH, addPostinstall(STRAYS));
  leftBehind(t, run);
  const resume = () => resumeBranch(run.repo, { branch: BRANCH, issue: 3, keep: true });
  assert.throws(resume, STOPPED_AFTER_KEEPING);
});

test("an undo that the install stops still names the kept branch", (t) => {
  const run = behind(t, BRANCH, addPostinstall(STRAYS));
  keptAtTipOfBranch(run);
  assert.throws(() => undoKept(run.repo, { branch: BRANCH, issue: 3 }), /dist\.js.* stays on kept\/3-/su);
});
