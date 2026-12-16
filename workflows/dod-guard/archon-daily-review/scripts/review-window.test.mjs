// What collect's digest says of the window it read (run-window.mjs): the
// whole window, however many runs it holds, up to a ceiling.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collected } from "./collect.mjs";
import { digestOver } from "./testing/window-digest.mjs";
import { HOUR_MS, MINUTE_MS, runsBack } from "./testing/window-runs.mjs";

const counted = ({ workflows }) =>
  workflows.reduce((sum, row) => sum + row.runs, 0);

test("a day of 450 runs is counted whole, early failures included", (t) => {
  // 450 runs over 22.5 hours, one every three minutes. The oldest five failed.
  const runs = runsBack(450, { everyMs: 3 * MINUTE_MS, failed: 5 });
  const { digest, limits } = digestOver(t, runs);
  const { reason } = collected(digest);

  assert.equal(digest.window.complete, true);
  assert.equal(counted(digest), 450);
  assert.deepEqual(
    digest.failures.map(({ id }) => id),
    runs.slice(-5).map(({ id }) => id),
  );
  assert.match(reason, /^450 runs in the last 24 hours \(5 failed\),/u);
  assert.doesNotMatch(reason, /only the newest/u);
  assert.deepEqual(limits, [400, 576]);
});

test("a window shorter than the first read ignores older runs", (t) => {
  // 300 runs in the last day, then 200 from before it, which the first read
  // takes as far as its 400th.
  const every = { everyMs: 4 * MINUTE_MS };
  const inside = runsBack(300, every);
  const before = runsBack(200, { ...every, startMs: 25 * HOUR_MS });
  const { digest, limits } = digestOver(t, [...inside, ...before]);

  assert.equal(digest.window.complete, true);
  assert.equal(counted(digest), 300);
  assert.deepEqual(limits, [400]);
});

test("a 168-hour window of 1000 runs is read whole too", (t) => {
  const runs = runsBack(1000, { everyMs: 10 * MINUTE_MS });
  const { digest, limits } = digestOver(t, runs, { hours: 168 });

  assert.equal(digest.window.complete, true);
  assert.equal(counted(digest), 1000);
  assert.match(collected(digest).reason, /^1000 runs in the last 168 hours/u);
  assert.deepEqual(limits, [400, 1210]);
});

test("a window with more runs than the ceiling is said to be cut", (t) => {
  // 5000 runs in the last 83 minutes: the read stops at 4000 and says so.
  const { digest, limits } = digestOver(t, runsBack(5000, { everyMs: 1000 }));

  assert.equal(digest.window.complete, false);
  assert.deepEqual(limits, [400, 4000]);
  assert.equal(counted(digest), 4000);
  assert.match(collected(digest).reason, /; only the newest 4000 runs/u);
});

test("a window past the row budget says how many runs it read", (t) => {
  // 400 runs over 20 hours, then 6000 one second apart.
  const slow = runsBack(400, { everyMs: 3 * MINUTE_MS });
  const dense = runsBack(6000, { everyMs: 1000, startMs: 20 * HOUR_MS });
  const { digest, limits } = digestOver(t, [...slow, ...dense]);

  assert.equal(digest.window.complete, false);
  assert.deepEqual(limits, [400, 576, 828, 1186]);
  assert.equal(digest.window.runsRead, 1186);
  assert.match(collected(digest).reason, /; only the newest 1186 runs/u);
});

test("a window of exactly the ceiling's runs is said to be cut", (t) => {
  // The read cannot see past its last row, so it cannot tell the window ends.
  const { digest } = digestOver(t, runsBack(4000, { everyMs: 1000 }));
  assert.equal(digest.window.complete, false);
});
