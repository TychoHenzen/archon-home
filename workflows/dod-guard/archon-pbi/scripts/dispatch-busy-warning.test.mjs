// A fire whose only output is Archon's own warning, such as the notice it logs
// while its database is busy, is read as a fire that printed nothing: the
// dispatch looks for a run of the stage that began after it before it calls the
// fire refused, and a refusal quotes Archon's real error line (#253).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answerOf } from "./dispatch-fire.mjs";
import * as late from "./dispatch-late.test-support.mjs";
import { readState } from "./dispatch-state.mjs";

const { admitted, dispatch, fireThatIsStillPreparing, iso, layout, REPO, TEN, YESTERDAY } = late;
const MIN = 60_000;
const BUSY = '{"level":40,"module":"db.sqlite","code":"SQLITE_BUSY","msg":"db.sqlite_busy_waiting"}';
const ERROR = "Error: no binding matches build-queue";

// A fire that ends within the wait with `stderr` and no receipt.
const endsWith = (stderr) => () => ({ status: 0, stdout: "", stderr });

test("E1: a late fire with only the busy warning is kept as a start with the run begun after it", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stderr.txt"), `${BUSY}\n`);
  const found = dispatch(made, { now: TEN + 30 * MIN, started: () => "run-started" });
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(JSON.parse(found.fired).fired, []);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN), run: "run-started" });
  assert.equal(readState(made.state, REPO).fires, undefined);
  assert.equal(existsSync(fire), false);
});

test("E2: a fire with the warning and then an error line fails, quoting the error line", (t) => {
  const made = layout(t);
  const started = () => assert.fail("looked for a run after a fire that printed an error");
  const found = dispatch(made, { now: TEN, run: endsWith(`${BUSY}\n${ERROR}\n`), started });
  assert.equal(found.fired.code, 1);
  assert.equal(found.fired.err, `metrics was refused: archon trigger fire failed: ${ERROR}`);
});

test("E3: a fire within the wait with only the busy warning is kept as a start with the run begun after it", (t) => {
  const made = layout(t);
  const asked = [];
  const started = (one, now) => {
    asked.push({ stage: one.stage, at: one.at, now });
    return "run-started";
  };
  const found = dispatch(made, { now: TEN + MIN, run: endsWith(`${BUSY}\n`), started });
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "metrics", status: "admitted", run: "run-started" }]);
  assert.equal(found.report.state, "started");
  assert.deepEqual(asked[0], { stage: "metrics", at: iso(TEN + MIN), now: TEN + MIN });
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN + MIN), run: "run-started" });
});

test("E4: a silent fire with only the busy warning and no matching run stays unresolved", (t) => {
  const made = layout(t);
  const fire = join(made.state, "fires", "fire-silent");
  const run = () => {
    mkdirSync(fire, { recursive: true });
    writeFileSync(join(fire, "stdout.txt"), "");
    writeFileSync(join(fire, "stderr.txt"), BUSY);
    return { running: false, stdout: "", stderr: BUSY, dir: fire, pid: 4243 };
  };
  const found = dispatch(made, { now: TEN, run, started: () => null });
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "metrics", status: "preparing", run: null }]);
  assert.equal(existsSync(fire), true);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN), run: null });
  assert.equal(readState(made.state, REPO).fires[0].id, "o-review");
});

test("a late silent fire with only the warning and no matching run stays unresolved", (t) => {
  const made = layout(t);
  const fire = fireThatIsStillPreparing(made);
  writeFileSync(join(fire, "stderr.txt"), BUSY);
  const found = dispatch(made, { now: TEN + 30 * MIN, started: () => null });
  assert.equal(typeof found.fired, "string");
  assert.deepEqual(JSON.parse(found.fired).fired, []);
  assert.equal(existsSync(fire), true);
  assert.equal(readState(made.state, REPO).fires.length, 1);
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN), run: null });
});

test("a fire with only the warning, whose runs cannot be listed, is looked at again by the next run", (t) => {
  const made = layout(t);
  const fire = join(made.state, "fires", "fire-2");
  const run = () => {
    mkdirSync(fire, { recursive: true });
    writeFileSync(join(fire, "stdout.txt"), "");
    writeFileSync(join(fire, "stderr.txt"), BUSY);
    return { running: false, stdout: "", stderr: BUSY, dir: fire, pid: 4243 };
  };
  const broken = () => {
    throw new Error("archon is down");
  };
  const first = dispatch(made, { now: TEN + MIN, run, started: broken });
  assert.equal(typeof first.fired, "string");
  assert.deepEqual(JSON.parse(first.fired).fired, [{ stage: "metrics", status: "preparing", run: null }]);
  assert.equal(existsSync(fire), true);
  const next = dispatch(made, { now: TEN + 20 * MIN, started: () => "run-started" });
  assert.equal(typeof next.fired, "string");
  assert.deepEqual(readState(made.state, REPO).stages.metrics, { at: iso(TEN + MIN), run: "run-started" });
  assert.equal(existsSync(fire), false);
});

test("Keeps: a fire with no receipt and a plain error line still fails, quoting that line", (t) => {
  const made = layout(t);
  const started = () => assert.fail("looked for a run after a fire that printed an error");
  const found = dispatch(made, { now: TEN, run: endsWith("no server\nmore\n"), started });
  assert.equal(found.fired.code, 1);
  assert.equal(found.fired.err, "metrics was refused: archon trigger fire failed: no server");
});

test("Keeps: a fire that printed a receipt is read from it, whatever else it printed", (t) => {
  const made = layout(t);
  const started = () => assert.fail("looked for a run after a fire that printed a receipt");
  const run = () => ({ status: 0, stdout: admitted, stderr: BUSY });
  const found = dispatch(made, { now: TEN, run, started });
  assert.deepEqual(JSON.parse(found.fired).fired, [{ stage: "metrics", status: "admitted", run: "run-new" }]);
});

test("answerOf skips every Archon log record below the error level, and quotes the first line after them", () => {
  const info = '{"level":30,"msg":"checkout prepared"}';
  const error = '{"level":50,"msg":"binding refused"}';
  const quoted = answerOf({ stdout: "", stderr: `${info}\n${BUSY}\n${ERROR}` });
  assert.equal(quoted.reason, `archon trigger fire failed: ${ERROR}`);
  assert.match(answerOf({ stdout: "", stderr: `${BUSY}\n${error}` }).reason, /failed: \{"level":50,/u);
  assert.match(answerOf({ stdout: "", stderr: `${BUSY}\n\n` }).reason, /no receipt and no error line$/u);
  assert.match(answerOf({ stdout: "", stderr: "" }).reason, /no receipt and no error line$/u);
  assert.match(answerOf({ stdout: "", stderr: '{"msg":"no level"}' }).reason, /failed: \{"msg":"no level"\}$/u);
});
