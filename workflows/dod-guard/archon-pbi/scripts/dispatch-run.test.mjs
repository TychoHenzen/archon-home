import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fireCommand, planCommand, reportCommand } from "./dispatch.mjs";
import { readState, stateDir, writeState } from "./dispatch-state.mjs";
import { admitted, bind, layout, NOW, PACK, planned, REPO } from "./dispatch-test-support.mjs";

test("fire starts the planned stages and records them and the stage it saw for the first time", (t) => {
  const { state, dir } = planned(t);
  const calls = [];
  const run = (file, args) => {
    calls.push(args[3]);
    return { status: 0, stdout: admitted, stderr: "" };
  };
  const out = JSON.parse(fireCommand({ dir, repository: REPO }, { state, now: NOW, run }));
  assert.deepEqual(out.fired, [{ stage: "merge", status: "admitted", run: "run-9" }]);
  assert.equal(calls.length, 1);
  const kept = readState(state, REPO).stages;
  assert.deepEqual(kept.merge, { at: new Date(NOW).toISOString(), run: "run-9" });
  assert.deepEqual(kept.metrics, { at: new Date(NOW).toISOString() });
});

test("a dry run starts nothing and records nothing", (t) => {
  const { state, dir } = planned(t);
  const run = () => assert.fail("a dry run must not fire");
  const out = JSON.parse(fireCommand({ dir, repository: REPO, "dry-run": "true" }, { state, now: NOW, run }));
  assert.deepEqual(out.fired, []);
  assert.deepEqual(readState(state, REPO).stages, {});
  assert.throws(() => fireCommand({ dir, repository: REPO, "dry-run": "yes" }, { state, now: NOW, run }), /dry_run/u);
});

test("a stage Archon is still preparing counts as started, and does not fail the node", (t) => {
  const { dir, state } = planned(t);
  const run = () => ({ running: true, stdout: "", stderr: "" });
  const out = JSON.parse(fireCommand({ dir, repository: REPO }, { state, now: NOW, run }));
  assert.deepEqual(out.fired, [{ stage: "merge", status: "preparing", run: null }]);
  assert.deepEqual(readState(state, REPO).stages.merge, { at: new Date(NOW).toISOString(), run: null });
});

test("a refused stage fails the node after the record keeps what did start", (t) => {
  const { triggers, state, dir } = layout(t);
  bind(triggers, "o-build", "pbi-build-queue", { inputs: { flow: "spec" } });
  const preview = () => ({ state: "preview", issue: 2, reason: "" });
  planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview });
  const refusal = JSON.stringify({
    outcome: "matched",
    bindings: [{ status: "complete", error: "capacity", requestStatus: "x" }],
  });
  const answerFor = (args) => (args[3].endsWith("o-merge.json") ? refusal : admitted);
  const run = (file, args) => ({ status: 0, stdout: answerFor(args), stderr: "" });
  const result = fireCommand({ dir, repository: REPO }, { state, now: NOW, run });
  assert.equal(result.code, 1);
  assert.match(result.err, /merge was refused: capacity/u);
  const kept = readState(state, REPO).stages;
  assert.equal(kept.merge, undefined);
  assert.equal(kept.build.run, "run-9");
  assert.ok(existsSync(join(dir, "dispatch", "fired.json")));
});

test("a stage the overlap rule skipped keeps its old record, so the next run tries again", (t) => {
  const { state, dir } = planned(t);
  writeState(state, REPO, { stages: { merge: { at: "2026-12-15T10:00:00.000Z", run: "run-old" } } });
  const skipped = JSON.stringify({ outcome: "matched", bindings: [{ status: "complete", requestStatus: "skipped" }] });
  fireCommand({ dir, repository: REPO }, { state, now: NOW, run: () => ({ status: 0, stdout: skipped, stderr: "" }) });
  assert.equal(readState(state, REPO).stages.merge.run, "run-old");
});

test("the record keeps the time of the plan, not of the fire that came minutes later", (t) => {
  const { state, dir } = planned(t);
  const later = NOW + 7 * 60_000;
  const run = () => ({ status: 0, stdout: admitted, stderr: "" });
  fireCommand({ dir, repository: REPO }, { state, now: later, run });
  assert.equal(readState(state, REPO).stages.merge.at, new Date(NOW).toISOString());
});

test("a queued request counts as started, and the record keeps its run", (t) => {
  const { state, dir } = planned(t);
  const queued = JSON.stringify({
    outcome: "matched",
    bindings: [{ status: "complete", requestStatus: "queued", disposition: { runId: "run-q" } }],
  });
  fireCommand({ dir, repository: REPO }, { state, now: NOW, run: () => ({ status: 0, stdout: queued, stderr: "" }) });
  assert.equal(readState(state, REPO).stages.merge.run, "run-q");
  assert.equal(JSON.parse(reportCommand({ dir })).state, "started");
});

test("a record that cannot be saved fails the node after the stages started", (t) => {
  const { dir } = planned(t);
  const root = scratch(t);
  const blocker = join(root, "a-file");
  writeFileSync(blocker, "not a folder");
  const run = () => ({ status: 0, stdout: admitted, stderr: "" });
  const result = fireCommand({ dir, repository: REPO }, { state: join(blocker, "inside"), now: NOW, run });
  assert.equal(result.code, 1);
  assert.match(result.err, /could not be saved .* interval stages never start/u);
  assert.deepEqual(JSON.parse(result.out).fired, [{ stage: "merge", status: "admitted", run: "run-9" }]);
});

test("the previews' Project snapshots are dropped once the plan is made, and again by the report", (t) => {
  const { triggers, state, dir } = layout(t);
  const preview = (stage) => {
    const folder = join(dir, "dispatch", stage.name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "annotated.json"), "x".repeat(1000));
    return { state: "idle", issue: null, reason: "idle" };
  };
  planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview });
  assert.ok(!existsSync(join(dir, "dispatch", "merge")));
  assert.ok(existsSync(join(dir, "dispatch", "plan.json")));
  mkdirSync(join(dir, "dispatch", "build"), { recursive: true });
  reportCommand({ dir });
  assert.ok(!existsSync(join(dir, "dispatch", "build")));
});

test("a preview that throws still leaves no snapshot behind", (t) => {
  const { triggers, state, dir } = layout(t);
  const preview = (stage) => {
    mkdirSync(join(dir, "dispatch", stage.name), { recursive: true });
    throw new Error("gh fell over");
  };
  const out = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(out.fire, ["merge"]);
  assert.ok(!existsSync(join(dir, "dispatch", "merge")));
});

test("report says started when a stage got a run, and idle otherwise, with no roots", (t) => {
  const { state, dir } = planned(t);
  const run = () => ({ status: 0, stdout: admitted, stderr: "" });
  fireCommand({ dir, repository: REPO }, { state, now: NOW, run });
  const started = JSON.parse(reportCommand({ dir }));
  assert.equal(started.state, "started");
  assert.deepEqual(started.roots, []);
  assert.equal(started.issue, null);
  assert.match(started.reason, /^started merge \(merge fire: #8 waits for it/u);
  const quiet = planned(t, { fireWhat: [] });
  fireCommand({ dir: quiet.dir, repository: REPO, "dry-run": "true" }, { state: quiet.state, now: NOW });
  const idle = JSON.parse(reportCommand({ dir: quiet.dir }));
  assert.equal(idle.state, "idle");
  assert.match(idle.reason, /^started no stage/u);
});

test("report of a run that planned nothing says so", (t) => {
  const { dir } = layout(t);
  const out = JSON.parse(reportCommand({ dir }));
  assert.equal(out.state, "idle");
  assert.match(out.reason, /planned nothing/u);
});

test("the record folder follows PBI_DISPATCH_STATE, and a lost record reads as empty", (t) => {
  const dir = scratch(t);
  assert.equal(stateDir({ PBI_DISPATCH_STATE: dir }), dir);
  assert.match(stateDir({ LOCALAPPDATA: "X" }), /X[\\/]archon-pbi[\\/]dispatch$/u);
  assert.deepEqual(readState(dir, REPO), { stages: {} });
  writeFileSync(join(dir, "o__r.json"), "garbage");
  assert.deepEqual(readState(dir, REPO), { stages: {} });
  writeState(dir, REPO, { stages: { merge: { at: "t" } } });
  assert.deepEqual(readState(dir, "O/R").stages.merge, { at: "t" });
});
