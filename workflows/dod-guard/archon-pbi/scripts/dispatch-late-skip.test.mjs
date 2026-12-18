// What a dispatch run does with the skip or the admission of a fire that Archon
// was still preparing when an earlier run stopped waiting for it, and what a
// dry run does with either.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fireCommand, planCommand } from "./dispatch.mjs";
import { readState } from "./dispatch-state.mjs";
import * as late from "./dispatch-late.test-support.mjs";

const { answers, admitted, dispatch, fireThatIsStillPreparing, HOUR, iso, layout, refused } = late;
const { REPO, skipped, TEN, YESTERDAY } = late;

const MIN = 60_000;

test("E2: a start Archon skips late is not a start, and the next run fires the stage again", (t) => {
  const made = layout(t);
  writeFileSync(join(fireThatIsStillPreparing(made), "stdout.txt"), skipped);
  const found = dispatch(made, { now: TEN + 15 * MIN, run: answers(admitted) });
  assert.deepEqual(found.plan.fire, ["metrics"]);
  assert.equal(typeof found.fired, "string", "a skip is not a failure");
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "metrics", status: "admitted", run: "run-new" }]);
  assert.equal(readState(made.state, REPO).stages.metrics.run, "run-new");
});

test("E2: a start skipped late and skipped again keeps the start before it", (t) => {
  const made = layout(t);
  writeFileSync(join(fireThatIsStillPreparing(made), "stdout.txt"), skipped);
  const found = dispatch(made, { now: TEN + 15 * MIN, run: answers(skipped) });
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "metrics", status: "skipped", run: null }]);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(YESTERDAY), run: "run-old" });
});

test("a slow fire that Archon later admits keeps the start and is not fired again before its interval", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), admitted);
  const found = dispatch(made, { now: TEN + 15 * MIN });
  assert.deepEqual(found.plan.fire, []);
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN), run: "run-new" });
  assert.equal(existsSync(fire), false);
  assert.deepEqual(dispatch(made, { now: TEN + 12 * HOUR }).plan.fire, []);
});

test("a dry run reads no late answer, reports none and leaves the record as it was", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), refused);
  const { triggers, state, dir } = made;
  const now = TEN + 30 * MIN;
  const preview = () => ({ state: "idle", issue: null, reason: "idle" });
  planCommand({ dir, repository: REPO, "dry-run": "true" }, { triggers, state, now, preview, alive: () => false });
  assert.equal(typeof fireCommand({ dir, repository: REPO, "dry-run": "true" }, { state, now }), "string");
  assert.ok(existsSync(fire));
  assert.equal(readState(state, REPO).fires.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8")).late, []);
});
