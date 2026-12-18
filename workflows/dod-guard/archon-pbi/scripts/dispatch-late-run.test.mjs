// What a dispatch run does with the answer of a fire that Archon was still
// preparing when an earlier run stopped waiting for it: whole runs of plan and
// fire over a record folder, with the clock and the fires' processes as seams.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fireCommand, planCommand, reportCommand } from "./dispatch.mjs";
import { readState, writeState } from "./dispatch-state.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));
const REPO = "o/r";
const HOUR = 3_600_000;
// The daily review's start yesterday at 09:00, and the fires of today.
const YESTERDAY = Date.parse("2026-12-14T09:00:00Z");
const TEN = Date.parse("2026-12-15T10:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

const receipt = (binding) => JSON.stringify({ outcome: "matched", bindings: [{ status: "complete", ...binding }] });
const admitted = receipt({ requestStatus: "admitted", disposition: { runId: "run-new" } });
const skipped = receipt({ requestStatus: "skipped" });
const refused = receipt({ error: "resource_capacity_conflict", requestStatus: "x" });
const idle = () => ({ state: "idle", issue: null, reason: "idle" });

// A repository whose only stage is a daily one, started yesterday at 09:00.
function layout(t) {
  const root = scratch(t);
  const made = { triggers: join(root, "triggers"), state: join(root, "state"), dir: join(root, "run") };
  mkdirSync(made.triggers, { recursive: true });
  mkdirSync(made.dir, { recursive: true });
  const launch = { cwd: process.cwd(), workflowName: "pbi-metrics", inputs: {}, isolation: { kind: "default" } };
  const binding = { version: 1, binding: { bindingId: "o-review", launch }, schedule: { intervalSeconds: 86400 } };
  writeFileSync(join(made.triggers, "o-review.json"), JSON.stringify(binding));
  writeState(made.state, REPO, { stages: { metrics: { at: iso(YESTERDAY), run: "run-old" } } });
  return made;
}

// One dispatch run at `now`: plan, then fire with `run` standing in for archon.
// `alive` says whether the processes of fires that are still going are alive.
function dispatch(made, { now, run = () => assert.fail("a stage was fired"), alive = () => false }) {
  const { triggers, state, dir } = made;
  const plan = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now, pack: PACK, preview: idle, alive }));
  const fired = fireCommand({ dir, repository: REPO }, { state, now, run });
  return { plan, fired, report: JSON.parse(reportCommand({ dir })) };
}

// The 10:00 run: it fires the review, and Archon is still preparing the start
// when the run stops waiting. Returns the folder the fire goes on writing to.
function fireThatIsStillPreparing(made) {
  const fires = join(made.state, "fires");
  const fire = join(fires, "fire-1");
  const run = () => {
    mkdirSync(fire, { recursive: true });
    writeFileSync(join(fire, "stdout.txt"), "");
    return { running: true, stdout: "", stderr: "", dir: fire, pid: 4242 };
  };
  const out = dispatch(made, { now: TEN, run });
  assert.deepEqual(JSON.parse(out.fired).fired, [{ stage: "metrics", status: "preparing", run: null }]);
  return fire;
}

test("E1: a refusal Archon answers late fails the next run, which fires the stage again, and no run after it", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  assert.equal(readState(made.state, REPO).stages.metrics.at, iso(TEN));

  // 10:15: Archon is still preparing the start, so the run leaves the stage alone.
  const waiting = dispatch(made, { now: TEN + 15 * 60_000, alive: () => true });
  assert.deepEqual(waiting.plan.fire, []);
  assert.equal(readState(made.state, REPO).stages.metrics.at, iso(TEN));

  // 10:20: Archon refuses the start. 10:30: the run finds the refusal.
  writeFileSync(join(fire, "stdout.txt"), refused);
  const found = dispatch(made, { now: TEN + 30 * 60_000, run: () => ({ status: 0, stdout: admitted, stderr: "" }) });
  assert.deepEqual(found.plan.fire, ["metrics"]);
  assert.equal(found.fired.code, 1);
  assert.match(found.fired.err, /^metrics: Archon refused the start the run of 2026-12-15T10:00:00.000Z fired/u);
  assert.match(found.fired.err, /resource_capacity_conflict/u);
  assert.deepEqual(JSON.parse(found.fired.out).fired, [{ stage: "metrics", status: "admitted", run: "run-new" }]);
  assert.equal(existsSync(fire), false);
  assert.equal(readState(made.state, REPO).stages.metrics.run, "run-new");

  // 10:45: the refusal is not reported again.
  const after = dispatch(made, { now: TEN + 45 * 60_000 });
  assert.equal(typeof after.fired, "string");
  assert.deepEqual(JSON.parse(after.fired).fired, []);
});

test("E1: a stage refused late and then skipped when fired again keeps the start before the refused one", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), refused);
  const found = dispatch(made, { now: TEN + 30 * 60_000, run: () => ({ status: 0, stdout: skipped, stderr: "" }) });
  assert.equal(found.fired.code, 1);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(YESTERDAY), run: "run-old" });
});

test("E2: a start Archon skips late is not a start, and the next run fires the stage again", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), skipped);
  const found = dispatch(made, { now: TEN + 15 * 60_000, run: () => ({ status: 0, stdout: admitted, stderr: "" }) });
  assert.deepEqual(found.plan.fire, ["metrics"]);
  assert.equal(typeof found.fired, "string", "a skip is not a failure");
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "metrics", status: "admitted", run: "run-new" }]);
  assert.equal(readState(made.state, REPO).stages.metrics.run, "run-new");
});

test("E2: a start that is skipped late and not due again keeps the start before it", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), skipped);
  const found = dispatch(made, { now: TEN + 15 * 60_000, run: () => ({ status: 0, stdout: skipped, stderr: "" }) });
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "metrics", status: "skipped", run: null }]);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(YESTERDAY), run: "run-old" });
});

test("a slow fire that Archon later admits keeps the start and is not fired again before its interval", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), admitted);
  const found = dispatch(made, { now: TEN + 15 * 60_000 });
  assert.deepEqual(found.plan.fire, []);
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN), run: "run-new" });
  assert.equal(existsSync(fire), false);
  const later = dispatch(made, { now: TEN + 12 * HOUR });
  assert.deepEqual(later.plan.fire, []);
});

test("a fire that ended without a receipt counts as refused and its stage is fired again", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stderr.txt"), "no server\nmore");
  const found = dispatch(made, { now: TEN + 15 * 60_000, run: () => ({ status: 0, stdout: admitted, stderr: "" }) });
  assert.equal(found.fired.code, 1);
  assert.match(found.fired.err, /archon trigger fire failed: no server/u);
  assert.deepEqual(found.plan.fire, ["metrics"]);
});

test("a fire whose folder is gone counts as refused, and the record forgets it", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  rmSync(fire, { recursive: true, force: true });
  const found = dispatch(made, { now: TEN + 15 * 60_000, run: () => ({ status: 0, stdout: admitted, stderr: "" }) });
  assert.match(found.fired.err, /output was gone/u);
  assert.equal(readState(made.state, REPO).fires, undefined);
});

test("a dry run reads no late answer, reports none and leaves the record as it was", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stdout.txt"), refused);
  const { triggers, state, dir } = made;
  const seams = { triggers, state, now: TEN + 30 * 60_000, pack: PACK, preview: idle, alive: () => false };
  planCommand({ dir, repository: REPO, "dry-run": "true" }, seams);
  const result = fireCommand({ dir, repository: REPO, "dry-run": "true" }, { state, now: seams.now });
  assert.equal(typeof result, "string");
  assert.ok(existsSync(fire));
  assert.equal(readState(state, REPO).fires.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8")).late, []);
});
