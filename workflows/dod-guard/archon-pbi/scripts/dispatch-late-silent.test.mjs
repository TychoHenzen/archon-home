// What a dispatch run does with a fire that ended without printing anything,
// which Archon can have started a run from all the same.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readState, writeState } from "./dispatch-state.mjs";
import * as late from "./dispatch-late.test-support.mjs";

const { answers, admitted, dispatch, fireThatIsStillPreparing, iso, layout } = late;
const { REPO, TEN, YESTERDAY } = late;

const MIN = 60_000;

test("E1: a silent fire whose run did start keeps its start and the run, and fails no run", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  // 10:30: the fire ended with nothing printed, and Archon had started a run at 10:02.
  const asked = [];
  const started = (one, now) => {
    asked.push({ stage: one.stage, at: one.at, now });
    return "run-started";
  };
  const found = dispatch(made, { now: TEN + 30 * MIN, started });
  // The plan node reads the answer, and the fire node reads it again to save it.
  const one = { stage: "metrics", at: iso(TEN), now: TEN + 30 * MIN };
  assert.deepEqual(asked, [one, one]);
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(found.plan.fire, []);
  assert.deepEqual(JSON.parse(found.fired).fired, []);
  assert.equal(existsSync(fire), false);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN), run: "run-started" });
  assert.equal(readState(made.state, REPO).fires, undefined);
});

test("E2: the run after a kept silent start skips the stage and starts no second one", (t) => {
  const made = layout(t);
  fireThatIsStillPreparing(made);
  dispatch(made, { now: TEN + 30 * MIN, started: () => "run-started" });
  const next = dispatch(made, { now: TEN + 59 * MIN, started: () => assert.fail("looked again") });
  assert.deepEqual(next.plan.fire, []);
  assert.match(next.plan.reason, /started 59 minutes ago, and its interval is 24 hours/u);
  assert.deepEqual(JSON.parse(next.fired).fired, []);
});

test("E1: a silent fire with no matching worker stays unresolved and does not fire twice", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  const cleanup = join(made.triggers, "o-cleanup.json");
  writeFileSync(cleanup, JSON.stringify({
    version: 1,
    binding: { bindingId: "o-cleanup", launch: { cwd: process.cwd(), workflowName: "worktree-cleanup", inputs: {} } },
    schedule: { intervalSeconds: 86400 },
  }));
  const existing = readState(made.state, REPO);
  writeState(made.state, REPO, {
    ...existing,
    stages: { ...existing.stages, cleanup: { at: iso(YESTERDAY), run: "cleanup-old" } },
  });
  const found = dispatch(made, { now: TEN + 30 * MIN, run: answers(admitted), started: () => null });
  assert.deepEqual(found.plan.fire, ["cleanup"]);
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "cleanup", status: "admitted", run: "run-new" }]);
  assert.equal(existsSync(fire), true);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN), run: null });
  assert.equal(readState(made.state, REPO).fires.length, 1);
  assert.equal(readState(made.state, REPO).fires[0].id, "o-review");
});

test("Keeps: a confirmed overlap skip puts its stage back to the start before it", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), late.skipped);
  const found = dispatch(made, { now: TEN + 30 * MIN, run: answers(late.skipped), started: () => null });
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(YESTERDAY), run: "run-old" });
});

test("Keeps: a fire that printed an error is refused without looking for a run", (t) => {
  const made = layout(t);
  writeFileSync(join(fireThatIsStillPreparing(made), "stderr.txt"), "no server\nmore");
  const started = () => assert.fail("looked for a run after a fire that printed an error");
  const found = dispatch(made, { now: TEN + 30 * MIN, run: answers(admitted), started });
  assert.equal(found.fired.code, 1);
  assert.match(found.fired.err, /archon trigger fire failed: no server/u);
});

test("Keeps: a fire that printed a refusal is refused without looking for a run", (t) => {
  const made = layout(t);
  writeFileSync(join(fireThatIsStillPreparing(made), "stdout.txt"), late.refused);
  const started = () => assert.fail("looked for a run after a fire that printed a refusal");
  const found = dispatch(made, { now: TEN + 30 * MIN, run: answers(admitted), started });
  assert.equal(found.fired.code, 1);
  assert.match(found.fired.err, /resource_capacity_conflict/u);
});
