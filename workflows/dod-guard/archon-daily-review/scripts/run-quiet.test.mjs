// What the digest says of a binding that started no run and of a run that has
// been live far too long (run-quiet.mjs), through collect's own digest.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { collected } from "./collect.mjs";
import { run } from "./testing/runs.mjs";
import { digestOver } from "./testing/window-digest.mjs";

const at = (stamp) => new Date(Date.parse(stamp)).toISOString();
const rowOf = (digest, binding) => digest.workflows.find((row) => row.binding === binding);

const BUILD = { id: "dod-guard-pbi-build-queue", workflow: "pbi-build-queue", seconds: 900 };
const METRICS = { id: "dod-guard-pbi-metrics", workflow: "pbi-metrics", seconds: 86_400 };
const DISPATCH = { id: "dod-guard-pbi-dispatch", workflow: "pbi-dispatch", seconds: 900 };

// E1: the 24 hours to 10:00 UTC on 2026-12-23.
test("E1: a binding that started no run in the window has a row, and only the one past its bound is stopped", (t) => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  const metrics = run({ workflow: "pbi-metrics", binding: METRICS.id, at: "2026-12-22T04:00:00Z" });
  const build = run({ workflow: "pbi-build-queue", binding: BUILD.id, at: "2026-12-21T09:00:00Z" });
  const { digest } = digestOver(t, [metrics, build], { now, bindings: [BUILD, METRICS] });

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

test("E1: a binding whose runs are all outside the listing is stopped only when the listing reaches past its bound", (t) => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  // The oldest run read began 20 hours ago: past the 2 hours a 15 minute
  // binding may be quiet, short of the 48 hours a daily one may.
  const other = run({ workflow: "pbi-merge-queue", binding: "x", at: "2026-12-22T14:00:00Z" });
  const { digest } = digestOver(t, [other], { now, bindings: [BUILD, METRICS] });

  assert.equal(rowOf(digest, BUILD.id).stopped, true);
  assert.equal(rowOf(digest, BUILD.id).lastStartedAt, null);
  assert.equal(rowOf(digest, BUILD.id).stoppedHours, null);
  assert.equal(rowOf(digest, METRICS.id).stopped, false);
});

test("a binding that started a run in the window keeps its counts and is not stopped", (t) => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  const fresh = run({ workflow: "pbi-build-queue", binding: BUILD.id, at: "2026-12-23T09:45:00Z" });
  const { digest } = digestOver(t, [fresh], { now, bindings: [BUILD] });

  const row = rowOf(digest, BUILD.id);
  assert.equal(row.runs, 1);
  assert.equal(row.completed, 1);
  assert.equal(row.stopped, false);
  assert.equal(row.lastStartedAt, "2026-12-23T09:45:00Z");
  assert.doesNotMatch(collected(digest).reason, /stopped/u);
});

test("a stage the dispatch run leaves out is never stopped", (t) => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  const dispatch = { ...DISPATCH, inputs: { stages: "merge build" } };
  const cleanup = { id: "dod-guard-worktree-cleanup", workflow: "worktree-cleanup", seconds: 900 };
  const refine = { id: "dod-guard-pbi-refine-queue", workflow: "pbi-refine-queue", seconds: 900 };
  const recent = run({ workflow: "pbi-dispatch", binding: dispatch.id, at: "2026-12-23T09:50:00Z" });
  // The listing reaches back two days, so a binding with no run in it has stopped.
  const older = run({ workflow: "pbi-merge-queue", binding: "dod-guard-pbi-merge-queue", at: "2026-12-21T09:00:00Z" });
  const { digest } = digestOver(t, [recent, older], { now, bindings: [dispatch, BUILD, cleanup, refine] });

  assert.equal(rowOf(digest, BUILD.id).stopped, true);
  assert.equal(rowOf(digest, cleanup.id).stopped, false);
  assert.equal(rowOf(digest, refine.id).stopped, false);
  assert.equal(rowOf(digest, dispatch.id).stopped, false);
});

// E2: the 12 hours to 10:43 UTC on 2026-12-23.
test("E2: a run pending since before the window is listed as stuck with its binding, status and age", (t) => {
  const now = Date.parse("2026-12-23T10:43:00Z");
  const dispatch = run({ workflow: "pbi-dispatch", status: "pending", binding: "write-off-pbi-dispatch", at: "2026-12-22T15:43:00Z" });
  const building = run({ workflow: "pbi-build-work", status: "running", binding: null, at: "2026-12-23T07:43:00Z" });
  const { digest } = digestOver(t, [], { now, hours: 12, live: [dispatch, building] });

  assert.deepEqual(
    digest.stuck.map(({ id, binding, status, ageHours, workflow }) => ({ id, binding, status, ageHours, workflow })),
    [{ id: dispatch.id, binding: "write-off-pbi-dispatch", status: "pending", ageHours: 19, workflow: "pbi-dispatch" }],
  );
  assert.equal(digest.stuck[0].startedAt, "2026-12-22T15:43:00Z");
  assert.match(collected(digest).reason, /, 0 stopped bindings, 1 stuck runs/u);
  assert.equal(collected(digest).state, "ready");
});

test("a paused run and a run live under 8 hours are not stuck", (t) => {
  const now = Date.parse("2026-12-23T10:43:00Z");
  const paused = run({ workflow: "pbi-ask", status: "paused", binding: null, at: "2026-12-21T10:00:00Z" });
  const edge = run({ workflow: "pbi-build-work", status: "running", binding: null, at: at("2026-12-23T02:43:00Z") });
  const { digest } = digestOver(t, [], { now, hours: 12, live: [paused, edge] });

  assert.deepEqual(digest.stuck, []);
  assert.equal(collected(digest).state, "quiet");
});

// E3: Windows' own timer.
test("E3: a dispatch binding's row names its scheduled task and says it is disabled", (t) => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  const tasks = [
    { name: "Archon-dod-guard-pbi-dispatch", enabled: false },
    { name: "Archon-write-off-pbi-dispatch", enabled: true },
  ];
  const { digest } = digestOver(t, [], { now, bindings: [DISPATCH, BUILD], tasks });

  assert.deepEqual(rowOf(digest, DISPATCH.id).task, { name: "Archon-dod-guard-pbi-dispatch", enabled: false });
  assert.equal(rowOf(digest, BUILD.id).task, null);
  assert.equal(digest.scheduledTasksRead, true);
});

test("a machine whose tasks cannot be read gives no task and says so", (t) => {
  const { digest } = digestOver(t, [], { bindings: [DISPATCH] });

  assert.equal(rowOf(digest, DISPATCH.id).task, null);
  assert.equal(digest.scheduledTasksRead, false);
});

// E4: the rules the review decides by.
test("E4: the policy tells the review to report each stopped repository, with the run to cancel or the task to turn on", () => {
  const policy = readFileSync(new URL("../policy.md", import.meta.url), "utf8").replace(/\s+/gu, " ");
  assert.match(policy, /one finding per repository/u);
  assert.match(policy, /`stopped`/u);
  assert.match(policy, /`stuck`/u);
  assert.match(policy, /run to cancel/u);
  assert.match(policy, /task to turn back on/u);
  const guide = readFileSync(new URL("../commands/review.md", import.meta.url), "utf8").replace(/\s+/gu, " ");
  assert.match(guide, /`stuck`:/u);
  assert.match(guide, /`lastStartedAt`/u);
});
