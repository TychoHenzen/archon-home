// How far back the digest reads to tell a stopped binding from one whose last
// run is older than the window (run-quiet.mjs, quiet-report.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { bindingStates } from "./run-quiet.mjs";
import { BUILD, METRICS, rowOf } from "./testing/quiet-bindings.mjs";
import { run } from "./testing/runs.mjs";
import { digestOver } from "./testing/window-digest.mjs";

const NOW = Date.parse("2026-12-23T10:00:00Z");
const HOUR = 3_600_000;
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();
const binding = ({ id, workflow, seconds }) => ({ id, workflow, intervalSeconds: seconds, problem: null });

// `count` runs of no binding, spread from `from` to `to` hours ago.
const filler = (count, from, to) =>
  Array.from({ length: count }, (_, i) =>
    run({ workflow: "pbi-merge-queue", binding: "x", at: at(from + ((to - from) * i) / count) }),
  );

test("E1: a binding whose newest run is older than the window listing has its start and hours", (t) => {
  // 600 runs fill the window and 200 more follow it, so the reads that hold the
  // window stop 200 runs short of these two.
  const daily = run({ workflow: "pbi-metrics", binding: METRICS.id, at: at(30) });
  const quiet = run({ workflow: "pbi-build-queue", binding: BUILD.id, at: at(49) });
  const all = [...filler(600, 0, 23), ...filler(200, 24.5, 28), daily, quiet];
  const { digest } = digestOver(t, all, { now: NOW, bindings: [BUILD, METRICS] });

  assert.ok(digest.window.runsRead < all.length - 1);
  assert.equal(rowOf(digest, BUILD.id).lastStartedAt, at(49));
  assert.equal(rowOf(digest, BUILD.id).stopped, true);
  assert.equal(rowOf(digest, BUILD.id).stoppedHours, 49);
  assert.equal(rowOf(digest, METRICS.id).lastStartedAt, at(30));
  assert.equal(rowOf(digest, METRICS.id).stopped, false);
});

// The daily binding's last run, 30 hours ago, is in no list below.
test("a live run older than the listing does not make a binding with no run read look stopped", () => {
  const listing = [run({ workflow: "pbi-merge-queue", binding: "x", at: at(25) })];
  const stuck = run({ workflow: "pbi-merge-queue", status: "pending", binding: "x", at: at(60) });
  const bindings = [binding({ ...METRICS, seconds: 86_400 })];

  const [state] = bindingStates({ bindings, runs: listing, live: [stuck], now: NOW, tasks: null });
  assert.equal(state.stopped, false);
  assert.equal(state.lastStartedAt, null);
});

test("a live run of a binding is its newest start when the listing holds none", () => {
  const listing = [run({ workflow: "pbi-merge-queue", binding: "x", at: at(25) })];
  const pending = run({ workflow: "pbi-metrics", status: "pending", binding: METRICS.id, at: at(60) });
  const bindings = [binding({ ...METRICS, seconds: 86_400 })];

  const [state] = bindingStates({ bindings, runs: listing, live: [pending], now: NOW, tasks: null });
  assert.equal(state.stopped, true);
  assert.equal(state.stoppedHours, 60);
  assert.equal(state.lastStartedAt, at(60));
});
