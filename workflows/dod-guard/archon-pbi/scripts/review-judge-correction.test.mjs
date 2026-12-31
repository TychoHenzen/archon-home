import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LENSES } from "./review-steps.mjs";
import { review } from "./testing/review-cli.mjs";
import { answersFile, judgeDir, lensAnswers, readJson, stageOf } from "./testing/review-judge-fixture.mjs";

// In frozen #55, reliability's missing answer hid hygiene's malformed result
// from candidates until the single correction round was already spent.
test("judged finds missing and extra rulings even with another lens's bad answer", (t) => {
  const { dir } = judgeDir(t);
  const hygiene = join(dir, "judge-hygiene.json");
  const original = readFileSync(hygiene, "utf8");
  const result = JSON.parse(original);
  const missing = result.rulings[0].slot;
  result.rulings[0].slot = "file:unassigned.mjs";
  writeFileSync(hygiene, JSON.stringify(result));
  const reliability = answersFile(dir, "reliability");
  const answer = readFileSync(reliability, "utf8");
  writeFileSync(reliability, "[]");
  const good = ["feature", "design"].map((lens) => readFileSync(join(dir, `judge-${lens}.json`), "utf8"));

  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(new Set(stageOf(dir, "judge").redo), new Set(["reliability", "hygiene"]));
  assert.match(readFileSync(join(dir, "redo-hygiene.txt"), "utf8"), /file:unassigned\.mjs.*not assigned/u);
  assert.ok(readFileSync(join(dir, "redo-hygiene.txt"), "utf8").includes(`missing ruling for slot ${missing}`));
  assert.match(readFileSync(join(dir, "redo-reliability.txt"), "utf8"), /missing answer for R1/u);
  const plan = review(["judge-plan", `--dir=${dir}`]);
  assert.deepEqual(LENSES.map((lens) => plan[lens]), ["skip", "skip", "run", "run"]);
  assert.equal(review(["merge-plan", `--dir=${dir}`]).state, "halt");

  writeFileSync(hygiene, original);
  writeFileSync(reliability, answer);
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "ready");
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).state, "halt");
  assert.deepEqual(["feature", "design"].map((lens) => readFileSync(join(dir, `judge-${lens}.json`), "utf8")), good);
});

test("repeated malformed hygiene ruling fails closed with no candidates or merge", (t) => {
  const { dir } = judgeDir(t);
  const hygiene = join(dir, "judge-hygiene.json");
  const result = readJson(hygiene);
  result.rulings = [];
  writeFileSync(hygiene, JSON.stringify(result));
  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(stageOf(dir, "judge").redo, ["hygiene"]);
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /refused twice:.*missing ruling/u);
  assert.equal(existsSync(join(dir, "candidates.json")), false);
  assert.equal(review(["merge-plan", `--dir=${dir}`]).state, "halt");
});
test("judged asks a lens again when it answered none of its questions or another lens's", (t) => {
  const { dir } = judgeDir(t);
  rmSync(answersFile(dir, "hygiene"));
  writeFileSync(answersFile(dir, "design"), JSON.stringify(lensAnswers(dir).feature));
  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(stageOf(dir, "judge").redo, ["design", "hygiene"]);
  const redo = readFileSync(join(dir, "redo-design.txt"), "utf8");
  assert.match(redo, /answers "F1", which is not a question of this lens/u);
  assert.match(readFileSync(join(dir, "redo-hygiene.txt"), "utf8"), /missing answer for H1/u);
});

test("an answer the judge could not find stays unanswered in the plan", (t) => {
  const { dir } = judgeDir(t);
  const [{ id, slot }] = lensAnswers(dir).hygiene;
  writeFileSync(
    answersFile(dir, "hygiene"),
    JSON.stringify([{ id, slot, status: "unanswered", searched: "read the test file, searched for parse-error" }]),
  );
  review(["judged", `--dir=${dir}`]);
  const saved = readJson(join(dir, "plan.json")).flatMap((entry) => entry.questions);
  assert.equal(saved.find((question) => question.id === id).status, "unanswered");
});
