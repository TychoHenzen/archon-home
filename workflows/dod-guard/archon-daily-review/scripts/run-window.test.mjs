// run-window.mjs: how many runs collect reads for its window, and how it
// stops: at the ceiling, at the row budget, and at a run it cannot date.
import assert from "node:assert/strict";
import { test } from "node:test";
import { listingRun, runsOfWindow } from "./run-window.mjs";
import { HOUR_MS, MINUTE_MS, NOW } from "./testing/window-runs.mjs";

const WINDOW = { now: NOW, since: NOW - 24 * HOUR_MS };
const total = (limits) => limits.reduce((sum, limit) => sum + limit, 0);
// `count` start times, ms before NOW, `everyMs` apart from `from` on.
const spaced = (count, everyMs, from = 0) =>
  Array.from({ length: count }, (_, i) => from + (i + 1) * everyMs);

// A listing of runs begun at `starts` (ms before NOW, newest first), and the
// limits it was read with.
function listingAt(starts) {
  const limits = [];
  const read = (limit) => {
    limits.push(limit);
    return starts.slice(0, limit).map((ago) => ({
      started_at: new Date(NOW - ago).toISOString(),
    }));
  };
  return { read, limits };
}

test("stops at once when Archon has no run at all", () => {
  const { read, limits } = listingAt([]);
  assert.deepEqual(runsOfWindow(read, WINDOW), { runs: [], complete: true });
  assert.deepEqual(limits, [400]);
});

test("a later run-list timeout keeps the last runs and marks window coverage incomplete", () => {
  const expected = Array.from({ length: 400 }, () => ({
    started_at: new Date(NOW - MINUTE_MS).toISOString(),
  }));
  let calls = 0;
  const result = runsOfWindow(() => {
    calls += 1;
    if (calls === 1) return expected;
    throw Object.assign(new Error("collection deadline"), { collectionDeadline: true });
  }, WINDOW);

  assert.deepEqual(result, { runs: expected, complete: false });
  assert.equal(calls, 2);
});

test("sizes its next read to the last one's rate, and reads on", () => {
  // One run every three minutes for the first 20 hours, 400 runs, then one a
  // minute: the first estimate falls short of the window's start.
  const slow = spaced(400, 3 * MINUTE_MS);
  const fast = spaced(2000, MINUTE_MS, 20 * HOUR_MS);
  const { read, limits } = listingAt([...slow, ...fast]);
  const { runs, complete } = runsOfWindow(read, WINDOW);

  assert.equal(complete, true);
  assert.deepEqual(limits, [400, 576, 724]);
  assert.equal(runs.length, 724);
  assert.ok(Date.parse(runs.at(-1).started_at) < WINDOW.since);
});

test("never asks for more than its ceiling, whatever the rate", () => {
  // Every run began at the same instant, so no rate can be read from them.
  const same = listingAt(Array.from({ length: 9000 }, () => MINUTE_MS));
  assert.equal(runsOfWindow(same.read, WINDOW).complete, false);
  assert.deepEqual(same.limits, [400, 4000]);

  // A run dated after `now` makes the span negative.
  const future = listingAt(Array.from({ length: 9000 }, () => -MINUTE_MS));
  assert.equal(runsOfWindow(future.read, WINDOW).complete, false);
  assert.deepEqual(future.limits, [400, 4000]);
});

test("stops when its reads would list more rows than the budget", () => {
  // 400 runs over 20 hours, then 20000 one second apart: every estimate
  // falls short, and reading on without a budget took 8 reads, 14,422 rows.
  const slow = spaced(400, 3 * MINUTE_MS);
  const dense = spaced(20000, 1000, 20 * HOUR_MS);
  const { read, limits } = listingAt([...slow, ...dense]);
  const { runs, complete } = runsOfWindow(read, WINDOW);

  assert.equal(complete, false);
  assert.deepEqual(limits, [400, 576, 828, 1186]);
  assert.ok(total(limits) <= 4400);
  assert.equal(runs.length, 1186);
});

test("stops at once when the oldest run it read has no start time", () => {
  const limits = [];
  const read = (limit) => {
    limits.push(limit);
    return Array.from({ length: limit }, () => ({}));
  };
  assert.equal(runsOfWindow(read, WINDOW).complete, false);
  assert.deepEqual(limits, [400]);
});

test("the run listing is read whole past processRunner's 64 MiB", () => {
  const size = 70 * 1024 * 1024;
  const print = `process.stdout.write("x".repeat(${size}))`;
  const reply = listingRun(process.execPath, ["-e", print]);

  assert.equal(reply.status, 0);
  assert.equal(reply.stdout.length, size);
});
