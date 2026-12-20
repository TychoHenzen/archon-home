import assert from "node:assert/strict";
import { test } from "node:test";
import { listRuns, startedAfter } from "./dispatch-started.mjs";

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

test("startedAfter finds none for a listing that fails, and for a stage that is not one", () => {
  const broken = () => {
    throw new Error("archon is down");
  };
  assert.equal(startedAfter(FIRE, NOW, { list: broken }), null);
  const list = listing(run("x", "daily-review", "2026-12-20T10:02:16Z"));
  assert.equal(startedAfter({ ...FIRE, stage: "nothing" }, NOW, { list }), null);
});

test("listRuns reads the runs archon prints, and throws when archon fails", () => {
  const said = (result) => () => result;
  const out = JSON.stringify({ runs: [run("a", "daily-review", "2026-12-20T10:02:16Z")] });
  assert.equal(listRuns("x", said({ status: 0, stdout: out })).length, 1);
  assert.deepEqual(listRuns("x", said({ status: 0, stdout: '{"ok":false}' })), []);
  assert.throws(() => listRuns("x", said({ status: 1, stdout: "", stderr: "down" })), /down/u);
});
