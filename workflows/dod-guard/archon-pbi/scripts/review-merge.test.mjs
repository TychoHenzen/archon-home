import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { prepFile, review } from "./testing/review-cli.mjs";
import { HEAD, judgeDir, stageOf } from "./testing/review-judge-fixture.mjs";

test("build writes the payload from the merge file and reports the recommendation", (t) => {
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  review(["build", `--dir=${dir}`, "--merged=run"]);
  const built = stageOf(dir, "build");
  assert.equal(built.state, "ready");
  assert.ok(["BLOCK", "REQUEST_CHANGES", "APPROVE"].includes(built.recommendation));
  assert.ok(existsSync(join(dir, "payload.json")));
});

test("a refused merge file gets one correction round, then blocks", (t) => {
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  writeFileSync(join(dir, "merge.json"), JSON.stringify({ groups: [], scanner: [] }));
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "redo");
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).failures, "");
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "blocked");
});

test("every step after a stopped one is a no-op", (t) => {
  const { dir } = judgeDir(t);
  writeFileSync(join(dir, "stage-plan.json"), JSON.stringify({ state: "blocked", blocked: "b1 failed" }));
  assert.equal(review(["judge-plan", `--dir=${dir}`]).state, "halt");
  assert.deepEqual(review(["judged", `--dir=${dir}`]), { state: "halt" });
  assert.equal(existsSync(join(dir, "stage-judge.json")), false);
  const post = review([
    "post",
    `--prep=${prepFile(dir, { state: "ready", dir, head: HEAD })}`,
    "--repository=o/r",
    "--pr=7",
  ]);
  assert.equal(post.outcome, "blocked");
  assert.equal(post.blocked, "b1 failed");
});
