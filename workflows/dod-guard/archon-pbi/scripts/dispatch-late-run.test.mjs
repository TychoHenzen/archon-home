// What a dispatch run does with the refusal of a fire that Archon was still
// preparing when an earlier run stopped waiting for it.
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readState } from "./dispatch-state.mjs";
import * as late from "./dispatch-late.test-support.mjs";

const { answers, admitted, dispatch, fireThatIsStillPreparing, iso, layout, planOnly, refused } = late;
const { REPO, skipped, TEN, YESTERDAY } = late;

const MIN = 60_000;

test("E1: a late refusal fails the next run, which fires the stage again, and no run after it", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  assert.equal(readState(made.state, REPO).stages.metrics.at, iso(TEN));
  // 10:15: Archon is still preparing the start, so the run leaves the stage alone.
  const waiting = dispatch(made, { now: TEN + 15 * MIN, alive: () => true });
  assert.deepEqual(waiting.plan.fire, []);
  assert.equal(readState(made.state, REPO).stages.metrics.at, iso(TEN));
  // 10:20: Archon refuses the start. 10:30: the run finds the refusal.
  writeFileSync(join(fire, "stdout.txt"), refused);
  const found = dispatch(made, { now: TEN + 30 * MIN, run: answers(admitted) });
  assert.deepEqual(found.plan.fire, ["metrics"]);
  assert.equal(found.fired.code, 1);
  assert.match(found.fired.err, /^metrics: Archon refused the start the run of 2026-12-15T10:00:00.000Z fired/u);
  assert.match(found.fired.err, /resource_capacity_conflict/u);
  assert.deepEqual(JSON.parse(found.fired.out).fired, [{ stage: "metrics", status: "admitted", run: "run-new" }]);
  assert.equal(existsSync(fire), false);
  assert.equal(readState(made.state, REPO).stages.metrics.run, "run-new");
  // 10:45: the refusal is not reported again.
  const after = dispatch(made, { now: TEN + 45 * MIN });
  assert.deepEqual(JSON.parse(after.fired).fired, []);
});

test("E1: a stage refused late and then skipped when fired again keeps the start before the refused one", (t) => {
  const made = layout(t);
  writeFileSync(join(fireThatIsStillPreparing(made), "stdout.txt"), refused);
  const found = dispatch(made, { now: TEN + 30 * MIN, run: answers(skipped) });
  assert.equal(found.fired.code, 1);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(YESTERDAY), run: "run-old" });
});

test("a fire that ended without a receipt counts as refused and its stage is fired again", (t) => {
  const made = layout(t);
  writeFileSync(join(fireThatIsStillPreparing(made), "stderr.txt"), "no server\nmore");
  const found = dispatch(made, { now: TEN + 15 * MIN, run: answers(admitted) });
  assert.equal(found.fired.code, 1);
  assert.match(found.fired.err, /archon trigger fire failed: no server/u);
  assert.deepEqual(found.plan.fire, ["metrics"]);
});

test("E1: a plan node that stops after it read a late refusal loses nothing, and the next run reports it", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), refused);
  planOnly(made, TEN + 30 * MIN);
  assert.ok(existsSync(fire));
  assert.equal(readState(made.state, REPO).fires.length, 1);
  assert.equal(readState(made.state, REPO).stages.metrics.at, iso(TEN));
  // The run that planned never fired, so the next one finds the refusal.
  const found = dispatch(made, { now: TEN + 45 * MIN, run: answers(admitted) });
  assert.equal(found.fired.code, 1);
  assert.match(found.fired.err, /resource_capacity_conflict/u);
  assert.equal(existsSync(fire), false);
});

test("a fire whose folder is gone counts as refused, and the record forgets it", (t) => {
  const made = layout(t);
  rmSync(fireThatIsStillPreparing(made), { recursive: true, force: true });
  const found = dispatch(made, { now: TEN + 15 * MIN, run: answers(admitted) });
  assert.match(found.fired.err, /output was gone/u);
  assert.equal(readState(made.state, REPO).fires, undefined);
});
