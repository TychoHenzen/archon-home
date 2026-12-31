import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PLAN_ROUNDS, REFUSED_PLAN } from "./review-plan.mjs";
import { readJson, stageOf, planDir, written, save, round, changed } from "./testing/review-plan-fixture.mjs";
import { review } from "./testing/review-cli.mjs";

test("a refused plan goes back to a fresh planner with the refusal and the plan it refused", (t) => {
  const { dir, good } = planDir(t);
  assert.deepEqual(round(dir), { state: "run", correction: "" });
  const long = changed(good, "R1", (question) => ({ ...question, question: `${"Is it removed ".repeat(20)}?` }));
  const refused = save(dir, written(long));
  assert.deepEqual([refused.state, refused.round], ["redo", 1]);
  assert.match(refused.problem, /R1/u);
  assert.doesNotMatch(refused.problem, /node:internal|\bat file:/u, "no stack trace in the correction");
  assert.deepEqual(readJson(join(dir, REFUSED_PLAN)), long);
  assert.equal(existsSync(join(dir, "plan.json")), false);
  assert.deepEqual(round(dir), { state: "run", correction: refused.problem });

  const options = { dir, artifacts: dir, pack: dir, plugin: dir };
  review(["scope", "--phase=plan", ...Object.entries(options).map(([name, value]) => `--${name}=${value}`)]);
  assert.equal(readJson(join(dir, "review-files.json")).previous_plan, join(dir, REFUSED_PLAN));

  const ready = save(dir, written(good));
  assert.deepEqual([ready.state, ready.round, ready.repairs], ["ready", 2, []]);
  assert.ok(ready.batches > 0 && ready.bodyBound > 0 && ready.commentBound > 0, JSON.stringify(ready));
  assert.equal(existsSync(join(dir, REFUSED_PLAN)), false);
  assert.deepEqual(round(dir), { state: "halt", correction: "" });
  assert.deepEqual(save(dir, written(long)), { state: "halt" }, "a ready plan is not replaced");
  assert.equal(stageOf(dir).state, "ready");
});

test("a plan refused on every round stops the review with the last refusal", (t) => {
  const { dir, good } = planDir(t);
  const bare = changed(good, "F1", ({ risk: _risk, ...question }) => question);
  for (let turn = 1; turn < PLAN_ROUNDS; turn += 1) {
    assert.deepEqual([save(dir, written(bare)).state, stageOf(dir).round], ["redo", turn]);
  }
  const last = save(dir, written(bare));
  assert.equal(last.state, "blocked");
  assert.match(last.blocked, new RegExp(`^the plan was refused ${PLAN_ROUNDS} times: .*F1`, "u"));
  assert.deepEqual(round(dir), { state: "halt", correction: "" });
});

test("a planner that returns no plan, or one that is not JSON, is asked again", (t) => {
  const { dir, good } = planDir(t);
  const none = save(dir, { outcome: "blocked", summary: "I could not read GitHub\nto verify the hold.", payload: "" });
  assert.equal(none.state, "redo");
  assert.equal(none.problem, "the planner returned no plan: I could not read GitHub to verify the hold.");
  assert.equal(existsSync(join(dir, REFUSED_PLAN)), false, "nothing to correct");
  const options = { dir, artifacts: dir, pack: dir, plugin: dir };
  const manifest = () => {
    review(["scope", "--phase=plan", ...Object.entries(options).map(([name, value]) => `--${name}=${value}`)]);
    return readJson(join(dir, "review-files.json"));
  };
  assert.equal(Object.hasOwn(manifest(), "previous_plan"), false);
  const broken = save(dir, { outcome: "written", summary: "planned", payload: "[{" });
  assert.match(broken.problem, /^the planner's payload is not JSON: /u);
  assert.equal(Object.hasOwn(manifest(), "previous_plan"), false);
  const wrapped = save(dir, { outcome: "written", summary: "planned", payload: JSON.stringify({ plan: good }) });
  assert.deepEqual([wrapped.state, wrapped.round], ["ready", 3]);
  assert.deepEqual(readJson(join(dir, "plan.json")), good);
});

test("plan-left keeps the loop going while a correction is owed, and a stopped review plans nothing", (t) => {
  const { dir, good } = planDir(t);
  const cli = fileURLToPath(new URL("./review.mjs", import.meta.url));
  const left = () => spawnSync(process.execPath, [cli, "plan-left", `--dir=${dir}`], { encoding: "utf8" }).status;
  assert.equal(left(), 0, "no plan stage yet");
  const bare = changed(good, "F1", ({ risk: _risk, ...question }) => question);
  review(["save-plan", `--dir=${dir}`], {}, JSON.stringify(written(bare)));
  assert.equal(left(), 1);
  review(["save-plan", `--dir=${dir}`], {}, JSON.stringify(written(good)));
  assert.equal(left(), 0);

  const stopped = planDir(t).dir;
  writeFileSync(join(stopped, "stage-prep.json"), JSON.stringify({ state: "blocked", blocked: "no diff" }));
  assert.deepEqual(round(stopped), { state: "halt", correction: "" });
  assert.deepEqual(save(stopped, written(good)), { state: "halt" });
  assert.equal(existsSync(join(stopped, "stage-plan.json")), false);
});
