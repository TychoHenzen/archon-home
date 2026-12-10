import assert from "node:assert/strict";
import { test } from "node:test";
import { counted, resetTally } from "../../archon-shared/scripts/gh-tally.mjs";
import { countedSnapshot, snapshotCost } from "./snapshot.mjs";

test("a closure snapshot's report says what GitHub charged for it", () => {
  const requests = { charged: 3, notModified: 209, passedThrough: 1 };
  const report = JSON.stringify({ output: "s.json", items: 104, requests });
  assert.deepEqual(snapshotCost(report), { charged: 4, free: 209 });
  const unsaid = '{"output":"snapshot.json"}';
  assert.deepEqual(snapshotCost(unsaid), { charged: 0, free: 0 });
  assert.deepEqual(snapshotCost("not json"), { charged: 0, free: 0 });
});

// On 2026-12-02 a snapshot stopped on the rate limit after many reads, and
// its failure reports none of them.
test("a failed snapshot counts as one whose requests are uncounted", (t) => {
  t.after(resetTally);
  resetTally();
  const requests = { charged: 2, notModified: 5 };
  countedSnapshot(["snapshot"], () => `${JSON.stringify({ requests })}\n`);
  const limited = new Error("gh: API rate limit exceeded (HTTP 403)");
  const failing = () => {
    throw limited;
  };

  assert.throws(() => countedSnapshot(["snapshot"], failing), limited);
  assert.deepEqual(counted(), { charged: 2, free: 5, uncounted: 1 });
});
