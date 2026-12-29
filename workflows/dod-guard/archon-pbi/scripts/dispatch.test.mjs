import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { checkCommand, shortOfRoom } from "./dispatch-room.mjs";
import { fireCommand, planCommand, preflightCommand, previewPick, reportCommand } from "./dispatch.mjs";
import { readState, stateDir, writeState } from "./dispatch-state.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));
const REPO = "o/r";
const NOW = Date.parse("2026-12-15T12:00:00Z");

function bind(triggers, id, workflow, { interval = 900, inputs = {} } = {}) {
  const launch = { cwd: process.cwd(), workflowName: workflow, inputs, isolation: { kind: "default" } };
  writeFileSync(
    join(triggers, `${id}.json`),
    JSON.stringify({ version: 1, binding: { bindingId: id, launch }, schedule: { intervalSeconds: interval } }),
  );
}

// A triggers folder with a merge queue and a daily metrics stage, a record
// folder and a run folder, as a dispatch run sees them.
function layout(t) {
  const root = scratch(t);
  const made = { triggers: join(root, "triggers"), state: join(root, "state"), dir: join(root, "run") };
  mkdirSync(made.triggers, { recursive: true });
  mkdirSync(made.dir, { recursive: true });
  bind(made.triggers, "o-merge", "pbi-merge-queue", { inputs: { flow: "spec" } });
  bind(made.triggers, "o-metrics", "pbi-metrics", { interval: 86400 });
  return made;
}

const admitted = JSON.stringify({
  outcome: "matched",
  bindings: [
    { status: "complete", error: null, forgeRefusal: null, requestStatus: "admitted", disposition: { runId: "run-9" } },
  ],
});

test("preflight names the repository and makes the run's folder", (t) => {
  const { dir } = layout(t);
  const out = JSON.parse(preflightCommand({ dir }, { repositoryFor: () => REPO }));
  assert.deepEqual(out, { repository: REPO });
  assert.ok(existsSync(join(dir, "dispatch")));
});

test("previewPick runs the stage's own pick with --pick-only=true and its limit", (t) => {
  const { dir } = layout(t);
  const calls = [];
  const run = (file, args, options) => {
    calls.push({ file, args, options });
    return { status: 0, stdout: JSON.stringify({ state: "preview", issue: 4, reason: "Todo" }), stderr: "" };
  };
  const build = { name: "build", workflow: "pbi-build-queue", limit: "merge_limit", inputs: { flow: "spec" } };
  const said = previewPick(build, { repository: REPO, dir, pack: PACK, run });
  assert.deepEqual(said, { state: "preview", issue: 4, reason: "Todo" });
  const args = calls[0].args;
  assert.ok(args[0].endsWith(join("archon-pbi", "scripts", "pbi.mjs")));
  assert.deepEqual(args.slice(1, 4), ["pick", "--queue=build", "--workflow=pbi-build-queue"]);
  assert.ok(args.includes("--pick-only=true"));
  assert.ok(args.includes("--merge-limit=3"));
  assert.ok(args.includes("--flow=spec"));
  assert.ok(args.includes(`--repository=${REPO}`));
  assert.equal(calls[0].options.cwd, process.cwd());
});

test("previewPick passes a limit only to the queue that has one, and the plan flow by default", (t) => {
  const { dir } = layout(t);
  const seen = [];
  const run = (file, args) => {
    seen.push(args);
    return { status: 0, stdout: "{\"state\":\"idle\",\"issue\":null,\"reason\":\"\"}", stderr: "" };
  };
  const seams = { repository: REPO, dir, pack: PACK, run };
  previewPick({ name: "merge", workflow: "pbi-merge-queue", inputs: {} }, seams);
  previewPick({ name: "refine", workflow: "pbi-refine-queue", limit: "todo_limit", inputs: {} }, seams);
  assert.ok(!seen[0].some((arg) => arg.includes("-limit")));
  assert.ok(seen[0].includes("--flow=plan"));
  assert.ok(seen[1].includes("--todo-limit=8"));
});

test("previewPick throws the last line of a failed pick's stderr", (t) => {
  const { dir } = layout(t);
  const run = () => ({ status: 2, stdout: "", stderr: "pbi.mjs: first\npbi.mjs: --flow must be plan or spec" });
  const merge = { name: "merge", workflow: "pbi-merge-queue", inputs: {} };
  assert.throws(() => previewPick(merge, { repository: REPO, dir, pack: PACK, run }), /--flow must be plan or spec/u);
});

test("plan writes what it chose and lists the stages to fire", (t) => {
  const { triggers, state, dir } = layout(t);
  const preview = (stage) => ({ state: "preview", issue: 8, reason: `${stage.name} root` });
  const out = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(out.fire, ["merge"]);
  assert.match(out.reason, /merge fire: #8 waits for it; metrics wait: first seen/u);
  const saved = JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8"));
  assert.deepEqual(saved.remember, ["metrics"]);
  assert.equal(saved.decisions.length, 2);
});

test("plan starts nothing and previews nothing while the machine is short of room", (t) => {
  const { triggers, state, dir } = layout(t);
  mkdirSync(join(dir, "dispatch"));
  writeFileSync(join(dir, "dispatch", "room.json"), JSON.stringify({ short: "low on disk" }));
  const preview = () => assert.fail("a pick was previewed");
  const out = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(out, { fire: [], reason: "merge skip: low on disk; metrics skip: low on disk" });
  const saved = JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8"));
  assert.deepEqual(saved.remember, []);
});

test("E1: a memory timeout leaves planning successful and a healthy next run starts the due queue", (t) => {
  const { triggers, state, dir } = layout(t);
  rmSync(join(triggers, "o-merge.json"));
  bind(triggers, "o-refine", "pbi-refine-queue", { inputs: { flow: "spec" } });
  const timeout = Object.assign(new Error("powershell.exe timed out"), { code: "ETIMEDOUT" });
  checkCommand(
    { dir, repository: REPO },
    { freeMb: 20_000, readMemory: () => { throw timeout; }, state, now: NOW, start: () => assert.fail("no disk alert") },
  );
  const preview = () => ({ state: "preview", issue: 8, reason: "Todo" });
  const held = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(held.fire, []);
  assert.match(shortOfRoom(dir), /timed out.*next scheduled run/u);
  fireCommand({ dir, repository: REPO }, { state, now: NOW, run: () => assert.fail("no stage starts") });
  const idle = JSON.parse(reportCommand({ dir }));
  assert.equal(idle.state, "idle");
  assert.match(idle.reason, /started no stage/u);
  assert.match(idle.reason, /timed out/u);

  checkCommand({ dir, repository: REPO }, { freeMb: 20_000, readMemory: () => 2048, state, now: NOW + 900_000 });
  const healthy = JSON.parse(
    planCommand({ dir, repository: REPO }, { triggers, state, now: NOW + 900_000, pack: PACK, preview }),
  );
  assert.deepEqual(healthy.fire, ["refine"]);
  const fired = JSON.parse(
    fireCommand({ dir, repository: REPO }, { state, now: NOW + 900_000, run: () => ({ status: 0, stdout: admitted, stderr: "" }) }),
  );
  assert.deepEqual(fired.fired.map(({ stage, status }) => [stage, status]), [["refine", "admitted"]]);
});

test("E2: a missing memory reading reports an idle deferral and starts no stage", (t) => {
  const { triggers, state, dir } = layout(t);
  checkCommand({ dir, repository: REPO }, { freeMb: 20_000, readMemory: () => null, state, now: NOW });
  const preview = () => assert.fail("a missing memory reading must not preview a stage");
  const planned = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(planned.fire, []);
  assert.match(planned.reason, /did not report available commit memory/u);
  assert.match(planned.reason, /next scheduled run/u);
  const fired = JSON.parse(fireCommand({ dir, repository: REPO }, { state, now: NOW, run: () => assert.fail("no stage starts") }));
  assert.deepEqual(fired.fired, []);
  const report = JSON.parse(reportCommand({ dir }));
  assert.equal(report.state, "idle");
  assert.match(report.reason, /did not report available commit memory/u);
  assert.match(report.reason, /next scheduled run/u);
});

test("plan narrows to the stages the stages input lists, and fails when no binding is here", (t) => {
  const { triggers, state, dir } = layout(t);
  const preview = () => ({ state: "idle", issue: null, reason: "idle" });
  const seams = { triggers, state, now: NOW, pack: PACK, preview };
  const out = JSON.parse(planCommand({ dir, repository: REPO, stages: "metrics" }, seams));
  assert.deepEqual(out.fire, []);
  assert.equal(JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8")).decisions.length, 1);
  const empty = scratch(t);
  assert.throws(() => planCommand({ dir, repository: REPO }, { ...seams, triggers: empty }), /no binding/u);
});

function planned(t, { fireWhat = ["merge"] } = {}) {
  const made = layout(t);
  const preview = () => ({ state: fireWhat.includes("merge") ? "preview" : "idle", issue: 8, reason: "x" });
  const seams = { triggers: made.triggers, state: made.state, now: NOW, pack: PACK, preview };
  planCommand({ dir: made.dir, repository: REPO }, seams);
  return made;
}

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

test("a record that cannot be saved fails the node, after the stages started", (t) => {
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
