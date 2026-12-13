// The runs the daily review's collect step reads for its window (review.mjs
// runsOfWindow): the whole window, however many runs it holds, up to a ceiling.
import assert from "node:assert/strict";
import { test } from "node:test";
import { initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { collected, gather, runsOfWindow } from "./review.mjs";
import { fakeRun, ok } from "./testing/fakes.mjs";
import { run } from "./testing/runs.mjs";

const HOUR_MS = 3_600_000;
const NOW = Date.parse("2026-11-25T00:00:00Z");
const MINUTE_MS = 60_000;

// `count` runs, newest first as Archon lists them, one every `everyMs`, the
// newest `startMs` before NOW. The oldest `failed` of them failed.
function runsBack(count, { everyMs, startMs = everyMs, failed = 0 }) {
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(NOW - startMs - index * everyMs).toISOString();
    return run({ at, status: index >= count - failed ? "failed" : "completed" });
  });
}

// An archon that lists `runs` as `archon workflow runs` does: the newest
// `--limit` of them. `limits` collects each limit it was asked for.
function archonWith(runs, limits) {
  return fakeRun([
    ["archon workflow runs --all --json --verbose --open", ok({ runs: [] })],
    [
      "archon workflow runs --all --json --verbose --limit",
      (said) => {
        const limit = Number(said.split("--limit ")[1]);
        limits.push(limit);
        return ok({ runs: runs.slice(0, limit) });
      },
    ],
    ["archon workflow list --json", ok({ workflows: [{ name: "pbi-build-queue" }] })],
    ["archon project list --json", ok({ projects: [] })],
  ]);
}

function digestOver(t, runs, { hours = 24 } = {}) {
  const limits = [];
  const archon = archonWith(runs, limits);
  const digest = gather({
    run: archon.fn,
    git: runGit,
    triggersDir: scratch(t, "rw-triggers-"),
    packDir: initRepo(t, "rw-pack-"),
    now: NOW,
    hours,
    self: "no-such-run",
    read: () => null,
  });
  return { digest, limits };
}

test("a day of 450 runs is counted whole, with the five failures from its early hours", (t) => {
  // 450 runs over 22.5 hours, one every three minutes. The oldest five failed.
  const runs = runsBack(450, { everyMs: 3 * MINUTE_MS, failed: 5 });
  const { digest, limits } = digestOver(t, runs);

  assert.equal(digest.window.complete, true);
  assert.equal(digest.workflows.reduce((sum, row) => sum + row.runs, 0), 450);
  assert.deepEqual(
    digest.failures.map(({ id }) => id),
    runs.slice(-5).map(({ id }) => id),
  );
  assert.match(collected(digest).reason, /^450 runs in the last 24 hours \(5 failed\),/u);
  assert.doesNotMatch(collected(digest).reason, /only the newest/u);
  assert.deepEqual(limits, [400, 576]);
});

test("a window shorter than the first read is read once, and older runs are not counted", (t) => {
  // 300 runs in the last day, then 200 from before it, which the first read
  // takes as far as its 400th.
  const inside = runsBack(300, { everyMs: 4 * MINUTE_MS });
  const before = runsBack(200, { everyMs: 4 * MINUTE_MS, startMs: 25 * HOUR_MS });
  const { digest, limits } = digestOver(t, [...inside, ...before]);

  assert.equal(digest.window.complete, true);
  assert.equal(digest.workflows.reduce((sum, row) => sum + row.runs, 0), 300);
  assert.deepEqual(limits, [400]);
});

test("a 168-hour window of 1000 runs is read whole too", (t) => {
  const runs = runsBack(1000, { everyMs: 10 * MINUTE_MS });
  const { digest, limits } = digestOver(t, runs, { hours: 168 });

  assert.equal(digest.window.complete, true);
  assert.equal(digest.workflows.reduce((sum, row) => sum + row.runs, 0), 1000);
  assert.equal(collected(digest).reason.startsWith("1000 runs in the last 168 hours"), true);
  assert.deepEqual(limits, [400, 1210]);
});

test("a window with more runs than the ceiling is still said to be cut", (t) => {
  // 5000 runs in the last 83 minutes: the read stops at 4000 and says so.
  const runs = runsBack(5000, { everyMs: 1000 });
  const { digest, limits } = digestOver(t, runs);

  assert.equal(digest.window.complete, false);
  assert.deepEqual(limits, [400, 4000]);
  assert.equal(digest.workflows.reduce((sum, row) => sum + row.runs, 0), 4000);
  assert.match(collected(digest).reason, /; only the newest 4000 runs were read$/u);
});

test("a window of exactly the ceiling's runs is said to be cut, since the read cannot see past its last row", (t) => {
  const { digest } = digestOver(t, runsBack(4000, { everyMs: 1000 }));
  assert.equal(digest.window.complete, false);
});

const WINDOW = { now: NOW, since: NOW - 24 * HOUR_MS };

// A listing of runs begun at `starts` (milliseconds before NOW, newest first),
// and the limits it was read with.
function listingAt(starts) {
  const limits = [];
  const read = (limit) => {
    limits.push(limit);
    return starts.slice(0, limit).map((ago) => ({ started_at: new Date(NOW - ago).toISOString() }));
  };
  return { read, limits };
}

test("runsOfWindow stops at once when Archon has no run at all", () => {
  const { read, limits } = listingAt([]);
  assert.deepEqual(runsOfWindow(read, WINDOW), { runs: [], complete: true });
  assert.deepEqual(limits, [400]);
});

test("runsOfWindow sizes its next read to the rate of the last, and reads again when the rate rose", () => {
  // One run every three minutes for the first 20 hours, 400 runs, then one a
  // minute: the first estimate falls short of the window's start.
  const slow = Array.from({ length: 400 }, (_, index) => (index + 1) * 3 * MINUTE_MS);
  const fast = Array.from({ length: 2000 }, (_, index) => 20 * HOUR_MS + (index + 1) * MINUTE_MS);
  const { read, limits } = listingAt([...slow, ...fast]);
  const { runs, complete } = runsOfWindow(read, WINDOW);

  assert.equal(complete, true);
  assert.deepEqual(limits, [400, 576, 724]);
  assert.equal(runs.length, 724);
  assert.ok(Date.parse(runs.at(-1).started_at) < WINDOW.since);
});

test("runsOfWindow never asks for more than its ceiling, whatever the rate", () => {
  // Every run began at the same instant, so no rate can be read from them.
  const { read, limits } = listingAt(Array.from({ length: 9000 }, () => MINUTE_MS));
  assert.equal(runsOfWindow(read, WINDOW).complete, false);
  assert.deepEqual(limits, [400, 4000]);

  // A run dated after `now` makes the span negative.
  const future = listingAt(Array.from({ length: 9000 }, () => -MINUTE_MS));
  assert.equal(runsOfWindow(future.read, WINDOW).complete, false);
  assert.deepEqual(future.limits, [400, 4000]);
});
