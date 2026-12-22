import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { listRuns, readLateAnswer, startedAfter } from "./dispatch-started.mjs";

const FIRE = { stage: "review", at: "2026-12-20T09:33:11.577Z" };
const NOW = Date.parse("2026-12-20T10:03:00Z");
const run = (id, workflow_name, started_at) => ({ id, workflow_name, started_at });
const listing = (...runs) => () => runs;

test("startedAfter names the first run of the stage's workflow that began after the fire", () => {
  const list = listing(
    run("late", "daily-review", "2026-12-20T10:02:50Z"),
    run("first", "daily-review", "2026-12-20T10:02:16Z"),
    run("before", "daily-review", "2026-12-20T09:00:00Z"),
  );
  assert.equal(startedAfter(FIRE, NOW, { list }), "first");
});

test("startedAfter ignores other workflows, runs before the fire and runs after the answer was read", () => {
  const list = listing(
    run("other", "pbi-metrics", "2026-12-20T10:02:16Z"),
    run("before", "daily-review", "2026-12-20T09:33:00Z"),
    run("after", "daily-review", "2026-12-20T10:04:00Z"),
  );
  assert.equal(startedAfter(FIRE, NOW, { list }), null);
});

test("startedAfter lets a listing that fails reach the caller, and finds none for a stage that is not one", () => {
  const broken = () => {
    throw new Error("archon is down");
  };
  assert.throws(() => startedAfter(FIRE, NOW, { list: broken }), /archon is down/u);
  const list = listing(run("x", "daily-review", "2026-12-20T10:02:16Z"));
  assert.equal(startedAfter({ ...FIRE, stage: "nothing" }, NOW, { list }), null);
});

test("listRuns reads the runs archon prints, and throws when archon fails", () => {
  const said = (result) => () => result;
  const out = JSON.stringify({ runs: [run("a", "daily-review", "2026-12-20T10:02:16Z")] });
  assert.equal(listRuns("x", said({ status: 0, stdout: out })).length, 1);
  const failed = said({ status: 0, stdout: '{"ok":false,"error":"not a project"}' });
  assert.throws(() => listRuns("x", failed), /not a project/u);
  assert.throws(() => listRuns("x", said({ status: 0, stdout: "{not json" })), /runs failed: its output was not JSON/u);
  assert.throws(() => listRuns("x", said({ status: 1, stdout: "", stderr: "down" })), /down/u);
  assert.throws(() => listRuns("x", said({ status: null, stdout: "", error: new Error("ETIMEDOUT") })), /ETIMEDOUT/u);
});

test("listRuns gives the archon spawn a timeout", () => {
  let options;
  const run = (_file, _args, given) => {
    options = given;
    return { status: 0, stdout: '{"runs":[]}' };
  };
  listRuns("x", run);
  assert.ok(options.timeout > 0);
});

test("readLateAnswer marks a fire with no receipt and no error line as silent, and no other", (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "stdout.txt"), "");
  assert.equal(readLateAnswer({ dir }).silent, true);
  writeFileSync(join(dir, "stderr.txt"), "boom");
  assert.equal(readLateAnswer({ dir }).silent, false);
  writeFileSync(join(dir, "stdout.txt"), JSON.stringify({ outcome: "no_match" }));
  assert.equal(readLateAnswer({ dir }).silent, false);
  assert.equal(readLateAnswer({ dir: join(dir, "gone") }).silent, undefined);
});
