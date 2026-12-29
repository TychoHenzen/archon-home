import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { LENSES } from "./review-steps.mjs";
import { findings, inputs } from "./review-io.mjs";
import { saveJudge } from "./review-judge.mjs";
import { review } from "./testing/review-cli.mjs";

const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");
const HEAD = "0909090909090909090909090909090909090909";
const CITED = "cited.txt";
const HERE = dirname(fileURLToPath(import.meta.url));

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const answersFile = (dir, lens) => join(dir, `answers-${lens}.json`);

function lensAnswers(dir) {
  const byLens = Object.fromEntries(LENSES.map((lens) => [lens, []]));
  for (const { slot, questions } of readJson(join(dir, "plan.json"))) {
    for (const { id, lens } of questions ?? []) {
      const answer = { id, slot, status: "answered", path: CITED, line: 1, fact: "the line says so" };
      byLens[lens.replace("review-pr-", "")].push(answer);
    }
  }
  return byLens;
}

function judgeDir(t) {
  const repo = initRepo(t, "pbi-review-repo-");
  writeFileSync(join(repo, CITED), "one line\n");
  commitAll(repo);
  const dir = scratch(t, "pbi-review-");
  cpSync(FIXTURE, dir, { recursive: true });
  rmSync(join(dir, "answers.json"));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: repo }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  const files = inputs(dir);
  findings(["slots", files.diff, files.pbi, files.subIssues, `--out=${join(dir, "slots.json")}`]);
  findings(["violations", files.scan, files.diff, `--out=${join(dir, "violations.json")}`]);
  const payload = readFileSync(join(dir, "plan.json"), "utf8");
  review(["save-plan", `--dir=${dir}`], {}, JSON.stringify({ outcome: "written", summary: "planned", payload }));
  assert.equal(readJson(join(dir, "stage-plan.json")).state, "ready");
  for (const [lens, answers] of Object.entries(lensAnswers(dir))) {
    writeFileSync(answersFile(dir, lens), JSON.stringify(answers));
  }
  for (const result of readJson(join(dir, "results.json"))) {
    writeFileSync(join(dir, `judge-${result.reviewer.replace("review-pr-", "")}.json`), JSON.stringify(result));
  }
  return dir;
}

test("typed replies derive slots from the plan and keep validated peers on a bad reply", (t) => {
  const dir = judgeDir(t);
  review(["judge-plan", `--dir=${dir}`]);
  const answers = lensAnswers(dir);
  for (const lens of LENSES) {
    const result = readFileSync(join(dir, `judge-${lens}.json`), "utf8");
    const reply = {
      outcome: "written",
      result,
      answers: answers[lens].map((answer) => ({ ...answer, slot: "wrong" })),
    };
    const saved = spawnSync(
      process.execPath,
      [join(HERE, "review.mjs"), "save-judge", `--dir=${dir}`, `--lens=${lens}`],
      { input: JSON.stringify(reply), encoding: "utf8" },
    );
    assert.equal(saved.status, 0, saved.stderr);
    assert.deepEqual(readJson(answersFile(dir, lens)), answers[lens]);
  }
  assert.throws(() => saveJudge({ dir, lens: "../escape" }, {}), /Unknown review lens/);
  const design = readFileSync(join(dir, "judge-design.json"), "utf8");
  saveJudge({ dir, lens: "design" }, { outcome: "written", result: design, answers: [] });
  assert.deepEqual(review(["judged", `--dir=${dir}`]).redo, ["design"]);
  saveJudge({ dir, lens: "design" }, { outcome: "written", result: design, answers: answers.design });
  assert.equal(review(["judged", `--dir=${dir}`]).state, "ready");
});

test("legacy PowerShell answer envelopes preserve citations and cannot hide duplicate ids", (t) => {
  const dir = judgeDir(t);
  const file = answersFile(dir, "reliability");
  const value = readJson(file);
  writeFileSync(file, JSON.stringify({ value, Count: value.length }));
  assert.equal(review(["judged", `--dir=${dir}`]).state, "ready");
  writeFileSync(file, JSON.stringify([...value, value[0]]));
  assert.match(review(["judged", `--dir=${dir}`]).blocked, /duplicate answer/);
});

test("restarting prep at the same head and base retains first-pass evidence", (t) => {
  const root = scratch(t);
  const repo = initRepo(t);
  writeFileSync(join(repo, "a.txt"), "a");
  commitAll(repo, "first");
  const head = git(repo, ["rev-parse", "HEAD"]);
  const ref = git(repo, ["branch", "--show-current"]);
  git(repo, ["remote", "add", "origin", "."]);
  const dir = join(root, `review-pr-7-${head.slice(0, 12)}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready", summary: "prior prep" }));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ pullRequest: 7, head, base: head, root: repo }));
  const artifacts = new Map([
    ["stage-plan.json", "durable plan"],
    ["unified0.diff", "durable diff"],
    ["scan.json", "durable scan"],
    ["pbi.json", "durable issue"],
    ["sub-issues.json", "durable child issues"],
    ["git-facts.txt", "durable Git facts"],
  ]);
  for (const [name, contents] of artifacts) {
    writeFileSync(join(dir, name), contents);
  }
  const gh = fakeGh(root, [
    ["pulls/7/reviews", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: head }, base: { ref } })],
  ]);
  const result = review([
    "prep",
    "--repository=o/r",
    "--pr=7",
    "--issue=9",
    `--repo=${repo}`,
    `--root=${root}`,
  ], gh.env);
  assert.equal(result.state, "ready", result.blocked);
  assert.equal(result.summary, "prior prep");
  for (const [name, contents] of artifacts) {
    assert.equal(readFileSync(join(dir, name), "utf8"), contents, name);
  }
});
