import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { LENSES } from "./review-steps.mjs";
import { review } from "./testing/review-cli.mjs";
import { CITED, judgeDir, stageOf } from "./testing/review-judge-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// E1: one of the four parallel judges wrote `added_list.tmp` at the top of the
// checkout. The file leaves the checkout, no judge runs again, and the review
// goes on to its merge round.
test("E1: a judge's untracked scratch file leaves the checkout and no judge runs again", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  mkdirSync(join(repo, "notes"));
  writeFileSync(join(repo, "notes", "more.txt"), "x\n");
  const results = LENSES.map((lens) => readFileSync(join(dir, `judge-${lens}.json`), "utf8"));
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "ready");
  assert.equal(git(repo, ["status", "--porcelain", "--untracked-files=all"]), "");
  assert.equal(readFileSync(join(dir, "checkout-scratch", "added_list.tmp"), "utf8"), "a.mjs\n");
  assert.equal(readFileSync(join(dir, "checkout-scratch", "notes", "more.txt"), "utf8"), "x\n");
  assert.deepEqual(
    LENSES.map((lens) => readFileSync(join(dir, `judge-${lens}.json`), "utf8")),
    results,
  );
  assert.ok(LENSES.every((lens) => !existsSync(join(dir, `redo-${lens}.txt`))));
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).state, "halt");
});

// Git lists an untracked nested repository as one folder entry, not its files.
test("E1: a judge's nested git folder beside a plain scratch file leaves the checkout whole", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  mkdirSync(join(repo, "nested"));
  git(join(repo, "nested"), ["init", "-q"]);
  writeFileSync(join(repo, "nested", "inner.txt"), "y\n");
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "ready");
  assert.equal(git(repo, ["status", "--porcelain", "--untracked-files=all"]), "");
  assert.equal(readFileSync(join(dir, "checkout-scratch", "nested", "inner.txt"), "utf8"), "y\n");
  assert.ok(existsSync(join(dir, "checkout-scratch", "nested", ".git")));
  assert.equal(readFileSync(join(dir, "checkout-scratch", "added_list.tmp"), "utf8"), "a.mjs\n");
});

test("Keeps: a judge that changes a tracked file in the checkout still stops the review", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, CITED), "changed\n");
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /a judge changed a tracked file in the checkout: M cited\.txt/u);
  assert.equal(review(["merge-plan", `--dir=${dir}`]).state, "halt");
});

test("Keeps: a judge that stages a new file in the checkout still stops the review", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "staged.txt"), "x\n");
  git(repo, ["add", "staged.txt"]);
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /a judge changed a tracked file in the checkout: A staged\.txt/u);
});

// Archon's guard cannot tell which of four parallel nodes changed the tree, so
// a judge that declared it failed all four when one wrote a scratch file.
test("E1: no judge node declares the checkout guard that fails all four together", () => {
  const text = readFileSync(join(HERE, "..", "..", "archon-pbi-review-judge", "pbi-review-judge.yaml"), "utf8");
  assert.equal(text.match(/^ +- id: judge-(?!plan)/gmu).length, 4);
  assert.doesNotMatch(text, /^\s+mutates_checkout:/mu);
});
