// What the digest says of a binding that started no run (run-quiet.mjs),
// through collect's own digest.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collected } from "./collect.mjs";
import { BUILD, DISPATCH, METRICS, rowOf } from "./testing/quiet-bindings.mjs";
import { run } from "./testing/runs.mjs";
import { digestOver } from "./testing/window-digest.mjs";

const NOW = Date.parse("2026-12-23T10:00:00Z");

// E1: the 24 hours to 10:00 UTC on 2026-12-23.
test("E1: a binding with no run in the window has a row, and only the one past its bound is stopped", (t) => {
  const metrics = run({ workflow: "pbi-metrics", binding: METRICS.id, at: "2026-12-22T04:00:00Z" });
  const build = run({ workflow: "pbi-build-queue", binding: BUILD.id, at: "2026-12-21T09:00:00Z" });
  const { digest } = digestOver(t, [metrics, build], { now: NOW, bindings: [BUILD, METRICS] });

  const quiet = rowOf(digest, BUILD.id);
  assert.equal(quiet.runs, 0);
  assert.equal(quiet.lastStartedAt, "2026-12-21T09:00:00Z");
  assert.equal(quiet.stopped, true);
  assert.equal(quiet.stoppedHours, 49);
  const daily = rowOf(digest, METRICS.id);
  assert.equal(daily.runs, 0);
  assert.equal(daily.lastStartedAt, "2026-12-22T04:00:00Z");
  assert.equal(daily.stopped, false);
  assert.equal(digest.workflows.length, 2);
  assert.match(collected(digest).reason, /, 1 stopped bindings, 0 stuck runs/u);
  assert.equal(collected(digest).state, "ready");
});

test("E1: with no run read for a binding, it is stopped only when the reads reach past its bound", (t) => {
  // The oldest run read began 20 hours ago: past the 2 hours a 15 minute
  // binding may be quiet, short of the 48 hours a daily one may.
  const other = run({ workflow: "pbi-merge-queue", binding: "x", at: "2026-12-22T14:00:00Z" });
  const { digest } = digestOver(t, [other], { now: NOW, bindings: [BUILD, METRICS] });

  assert.equal(rowOf(digest, BUILD.id).stopped, true);
  assert.equal(rowOf(digest, BUILD.id).lastStartedAt, null);
  assert.equal(rowOf(digest, BUILD.id).stoppedHours, null);
  assert.equal(rowOf(digest, METRICS.id).stopped, false);
});

test("Keeps: a binding that started a run in the window keeps its counts and is not stopped", (t) => {
  const fresh = run({ workflow: "pbi-build-queue", binding: BUILD.id, at: "2026-12-23T09:45:00Z" });
  const { digest } = digestOver(t, [fresh], { now: NOW, bindings: [BUILD] });

  const row = rowOf(digest, BUILD.id);
  assert.equal(row.runs, 1);
  assert.equal(row.completed, 1);
  assert.equal(row.stopped, false);
  assert.equal(row.lastStartedAt, "2026-12-23T09:45:00Z");
  assert.doesNotMatch(collected(digest).reason, /stopped/u);
});

test("E1: a live queue worker explains an old queue start and is identified in its row", (t) => {
  const lastQueueStart = run({
    workflow: "pbi-build-queue",
    binding: BUILD.id,
    at: "2027-01-01T08:25:00Z",
  });
  const worker = run({
    id: "19e87e99-1c61-40a3-80fd-c7178e171c63",
    workflow: "pbi-build-work",
    status: "running",
    binding: null,
    at: "2027-01-01T13:00:00Z",
  });
  const { digest } = digestOver(t, [lastQueueStart], {
    now: Date.parse("2027-01-01T13:23:00Z"),
    hours: 24,
    live: [worker],
    bindings: [BUILD],
  });

  const build = rowOf(digest, BUILD.id);
  assert.equal(build.lastStartedAt, "2027-01-01T08:25:00Z");
  assert.equal(build.stopped, false);
  assert.deepEqual(build.activeWorkers, [
    { id: "19e87e99-1c61-40a3-80fd-c7178e171c63", status: "running", startedAt: "2027-01-01T13:00:00Z" },
  ]);
});

test("Keeps: a disabled dispatcher with no starts is still reported as stopped", (t) => {
  const { digest } = digestOver(t, [], {
    now: Date.parse("2027-01-01T13:23:00Z"),
    bindings: [DISPATCH],
    tasks: [{ name: "Archon-dod-guard-pbi-dispatch", enabled: false }],
  });

  const dispatch = rowOf(digest, DISPATCH.id);
  assert.equal(dispatch.lastStartedAt, null);
  assert.equal(dispatch.stopped, true);
  assert.deepEqual(dispatch.task, { name: "Archon-dod-guard-pbi-dispatch", enabled: false });
});

test("a stage the dispatch run leaves out is never stopped", (t) => {
  const dispatch = { ...DISPATCH, inputs: { stages: "merge build" } };
  const cleanup = { id: "dod-guard-worktree-cleanup", workflow: "worktree-cleanup", seconds: 900 };
  const refine = { id: "dod-guard-pbi-refine-queue", workflow: "pbi-refine-queue", seconds: 900 };
  const recent = run({ workflow: "pbi-dispatch", binding: dispatch.id, at: "2026-12-23T09:50:00Z" });
  // The listing reaches back two days, so a binding with no run in it has stopped.
  const older = run({ workflow: "pbi-merge-queue", binding: "dod-guard-pbi-merge-queue", at: "2026-12-21T09:00:00Z" });
  const bindings = [dispatch, BUILD, cleanup, refine];
  const { digest } = digestOver(t, [recent, older], { now: NOW, bindings });

  assert.equal(rowOf(digest, BUILD.id).stopped, true);
  assert.equal(rowOf(digest, cleanup.id).stopped, false);
  assert.equal(rowOf(digest, refine.id).stopped, false);
  assert.equal(rowOf(digest, dispatch.id).stopped, false);
});
