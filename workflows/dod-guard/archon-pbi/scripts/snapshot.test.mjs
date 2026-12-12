import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { counted, resetTally } from "../../archon-shared/scripts/gh-tally.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fullSnapshot } from "./closure-run.mjs";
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

// closure-run.mjs takes the snapshot for the pick and for the queues' own
// reads, so the count of its requests is made there. `closes` is what the
// closure plan holds, whichever snapshot it is asked about.
function closureOf({ closes = [] } = {}) {
  const ran = [];
  const run = (file, [, command, ...args]) => {
    ran.push(command);
    const output = args.find((arg) => arg.startsWith("--output="))?.slice("--output=".length);
    if (output) {
      writeFileSync(output, JSON.stringify({ issues: [] }));
    }
    if (command === "snapshot") {
      return JSON.stringify({ requests: { charged: 3, notModified: 10 } });
    }
    return command === "plan" ? JSON.stringify({ closes, statusRepairs: [] }) : "";
  };
  return { ran, github: { run, epics: () => [] } };
}

test("a whole read counts each snapshot it takes, and says what closes remain", (t) => {
  t.after(resetTally);
  resetTally();
  const dir = scratch(t, "pbi-counted-");
  const { ran, github } = closureOf({ closes: [{ number: 5 }] });

  const merge = { queue: "merge", repository: "o/r", dir, plan: true };
  const taken = fullSnapshot(merge, github);

  const order = ["snapshot", "plan", "apply", "snapshot", "annotate", "plan"];
  assert.deepEqual(ran, order, "the apply is followed by a second snapshot");
  assert.deepEqual(taken, { read: { issues: [], epics: [] }, pending: 1 });
  assert.deepEqual(counted(), { charged: 6, free: 20, uncounted: 0 });
});

test("a read that does not ask for the plan makes no plan call of its own", (t) => {
  t.after(resetTally);
  resetTally();
  const { ran, github } = closureOf({ closes: [{ number: 5 }] });

  const build = { queue: "build", repository: "o/r", dir: scratch(t, "pbi-counted-") };
  const taken = fullSnapshot(build, github);

  assert.deepEqual(ran, ["snapshot", "annotate"]);
  assert.equal(taken.pending, null);
  assert.deepEqual(counted(), { charged: 3, free: 10, uncounted: 0 });
});
