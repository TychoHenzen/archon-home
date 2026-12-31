import assert from "node:assert/strict";
import { test } from "node:test";
import { readOpen } from "./run-open.mjs";
import { HOUR_MS, MINUTE_MS, runsBack } from "./testing/window-runs.mjs";

const failedRuns = (count) =>
  runsBack(count, { everyMs: 10 * MINUTE_MS, startMs: 30 * HOUR_MS, failed: count });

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

