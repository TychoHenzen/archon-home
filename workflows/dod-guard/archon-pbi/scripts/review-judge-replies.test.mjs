import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { test } from "node:test";
import { LENSES } from "./review-steps.mjs";
import { saveJudge } from "./review-judge.mjs";
import { review } from "./testing/review-cli.mjs";
import { answersFile, judgeDir, lensAnswers, readJson, stageOf } from "./testing/review-judge-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

test("typed replies derive slots from the plan and keep validated peers on a bad reply", (t) => {
  const { dir } = judgeDir(t);
  review(["judge-plan", `--dir=${dir}`]);
  const answers = lensAnswers(dir);
  for (const lens of LENSES) {
    const result = readFileSync(join(dir, `judge-${lens}.json`), "utf8");
    const reply = { outcome: "written", result, answers: answers[lens].map(answer => ({ ...answer, slot: "wrong" })) };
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
  const { dir } = judgeDir(t);
  const file = answersFile(dir, "reliability");
  const value = readJson(file);
  writeFileSync(file, JSON.stringify({ value, Count: value.length }));
  assert.equal(review(["judged", `--dir=${dir}`]).state, "ready");
  writeFileSync(file, JSON.stringify([...value, value[0]]));
  assert.match(review(["judged", `--dir=${dir}`]).blocked, /duplicate answer/);
});
