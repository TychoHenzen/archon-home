// What collect's digest says of the open list it read, the failed runs nothing
// picked up: every one of them up to a ceiling, and a cut once it is reached.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collected } from "./collect.mjs";
import { readOpen } from "./run-open.mjs";
import { digestOver } from "./testing/window-digest.mjs";
import { HOUR_MS, MINUTE_MS, runsBack } from "./testing/window-runs.mjs";

// `count` failed runs from before the window, newest first.
const failedRuns = (count) =>
  runsBack(count, { everyMs: 10 * MINUTE_MS, startMs: 30 * HOUR_MS, failed: count });

test("all 242 open failed runs reach the digest and the reason, with no cut", (t) => {
  // 242 is how many open failed runs this machine held on 2026-12-14.
  const open = failedRuns(242);
  const { digest } = digestOver(t, [], { open });
  const { reason, open: counted } = collected(digest);

  assert.deepEqual(
    digest.open.map(({ id }) => id),
    open.map(({ id }) => id),
  );
  assert.deepEqual(digest.openRead, { complete: true, runsRead: 242 });
  assert.equal(counted, 242);
  assert.match(reason, /, 242 failed runs nothing picked up, /u);
  assert.doesNotMatch(reason, /only/u);
});

test("450 open failed runs are cut at 400, and the digest and the reason say so", (t) => {
  const open = failedRuns(450);
  const { digest } = digestOver(t, [], { open });
  const { reason, open: counted } = collected(digest);

  assert.deepEqual(
    digest.open.map(({ id }) => id),
    open.slice(0, 400).map(({ id }) => id),
  );
  assert.deepEqual(digest.openRead, { complete: false, runsRead: 400 });
  assert.equal(counted, 400);
  assert.match(reason, /, 400 failed runs nothing picked up, /u);
  assert.match(reason, /; only 400 of the failed runs nothing picked up were read$/u);
});

test("an open list of exactly the ceiling's runs is said to be cut", (t) => {
  // The read cannot see past its last row, so it cannot tell the list ends.
  const { digest } = digestOver(t, [], { open: failedRuns(400) });
  assert.deepEqual(digest.openRead, { complete: false, runsRead: 400 });
  const { digest: shorter } = digestOver(t, [], { open: failedRuns(399) });
  assert.deepEqual(shorter.openRead, { complete: true, runsRead: 399 });
});

test("lookups stop nine minutes into collect, and the cut is said", (t) => {
  // The window's read takes 8 minutes, then each open run takes 15 seconds.
  let reads = 0;
  const clock = (limits) => (limits.length === 0 ? 0 : 8 * MINUTE_MS + 15_000 * reads++);
  const open = failedRuns(242);
  const { digest } = digestOver(t, [], { open, clock });

  assert.deepEqual(
    digest.open.map(({ id }) => id),
    open.slice(0, 4).map(({ id }) => id),
  );
  assert.deepEqual(digest.openRead, { complete: false, runsRead: 4 });
  assert.match(collected(digest).reason, /; only 4 of the failed runs nothing picked up were read$/u);
});

test("an open-run lookup timeout keeps completed evidence and marks coverage incomplete", () => {
  const first = failedRuns(3).map((entry) => ({
    ...entry,
    metadata: { ...entry.metadata, inputs: { issue: "9" } },
  }));
  let issueReads = 0;
  const context = {
    run: (_command, args) => {
      if (issueReads++ === 1) throw Object.assign(new Error("collection deadline"), { collectionDeadline: true });
      return { status: 0, stdout: JSON.stringify({ state: "open", title: "issue" }) };
    },
    git: () => ({ status: 0, stdout: "" }),
    now: Date.parse("2026-11-25T00:00:00Z"),
    known: { runs: first, bindings: [], installed: [] },
    repositoryOfRun: () => "o/r",
  };
  const result = readOpen(() => first, context, () => true);

  assert.equal(result.entries.length, 1);
  assert.deepEqual(result.read, { complete: false, runsRead: 1 });
});

test("a cut window and a cut open list are each said, the window first", (t) => {
  const { digest } = digestOver(t, runsBack(5000, { everyMs: 1000 }), { open: failedRuns(450) });
  assert.equal(digest.window.complete, false);
  assert.match(
    collected(digest).reason,
    /; only the newest 4000 runs were read; only 400 of the failed runs nothing picked up were read$/u,
  );
});

test("no open runs is a whole list, and no cut is said", (t) => {
  const { digest } = digestOver(t, runsBack(10, { everyMs: MINUTE_MS }));
  assert.deepEqual(digest.openRead, { complete: true, runsRead: 0 });
  assert.doesNotMatch(collected(digest).reason, /only/u);
});
