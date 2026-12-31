import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LENSES } from "./review-steps.mjs";
import { review } from "./testing/review-cli.mjs";
import { answersFile, judgeDir, lensAnswers, readJson, stageOf } from "./testing/review-judge-fixture.mjs";

test("judge-plan briefs each lens on its own questions and where to write its answers", (t) => {
  const { dir } = judgeDir(t);
  const plan = review(["judge-plan", `--dir=${dir}`]);
  assert.deepEqual(
    LENSES.map((lens) => plan[lens]),
    ["run", "run", "run", "run"],
  );
  const brief = readJson(join(dir, "brief-design.json"));
  assert.equal(brief.answers, answersFile(dir, "design"));
  assert.deepEqual(
    brief.slots.flatMap(({ questions }) => questions.map(({ id, files }) => [id, files.length])),
    [["D1", 1]],
  );
});

// The planned bounds on the review's size are known before any judge runs.
test("save-plan reports the largest body and inline comment the review can post", (t) => {
  const { dir } = judgeDir(t);
  const planned = stageOf(dir, "plan");
  assert.ok(planned.bodyBound > 0 && planned.bodyBound <= 8000, JSON.stringify(planned));
  assert.ok(planned.commentBound > 0 && planned.commentBound <= 2000, JSON.stringify(planned));
});

test("judged merges the judges' answers and saves every question as verified", (t) => {
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "ready");
  const merged = readJson(join(dir, "answers.json")).answers;
  assert.deepEqual(merged.map(({ id }) => id).sort(), ["D1", "F1", "H1", "R1"]);
  const statuses = readJson(join(dir, "plan.json")).flatMap((entry) => entry.questions.map(({ status }) => status));
  assert.deepEqual([...new Set(statuses)], ["verified"]);
});

// A judge that cites a line the file does not have made the answer up, so it
// alone is asked again, and a second bad answers file stops the review.
test("judged sends a bad citation back to the lens that wrote it, once", (t) => {
  const { dir } = judgeDir(t);
  const [answer] = lensAnswers(dir).reliability;
  writeFileSync(answersFile(dir, "reliability"), JSON.stringify([{ ...answer, line: 99 }]));
  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(stageOf(dir, "judge"), { state: "redo", round: 1, redo: ["reliability"] });
  assert.match(readFileSync(join(dir, "redo-reliability.txt"), "utf8"), /answers-reliability\.json: R1: /u);
  assert.equal(existsSync(join(dir, "answers.json")), false);
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /refused twice: review-pr-reliability/u);
});

test("judged accepts four valid judge files and records the candidate counts", (t) => {
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  const judge = stageOf(dir, "judge");
  assert.equal(judge.state, "ready");
  assert.ok(existsSync(join(dir, "candidates.json")));
  assert.equal(review(["merge-plan", `--dir=${dir}`]).state, judge.judged + judge.scanner > 0 ? "run" : "skip");
});

test("judged asks only the refused lens for its one correction, and blocks on a second refusal", (t) => {
  const { dir } = judgeDir(t);
  writeFileSync(
    join(dir, "judge-design.json"),
    JSON.stringify({ reviewer: "review-pr-feature", rulings: [], findings: [] }),
  );
  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(stageOf(dir, "judge"), { state: "redo", round: 1, redo: ["design"] });
  assert.match(readFileSync(join(dir, "redo-design.txt"), "utf8"), /not review-pr-design/u);
  const plan = review(["judge-plan", `--dir=${dir}`]);
  assert.deepEqual(
    LENSES.map((lens) => plan[lens]),
    ["skip", "run", "skip", "skip"],
  );
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "blocked");
  assert.match(stageOf(dir, "judge").blocked, /refused twice/u);
});
