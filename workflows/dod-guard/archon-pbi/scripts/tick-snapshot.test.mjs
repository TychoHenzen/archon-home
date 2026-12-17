// The Project read of the discovery and follow-up queues' collect steps: a
// tick that cannot read the Project this time, for want of API budget or
// because the Project changed under the read (#205), ends busy, and the next
// tick reads it again. A real read failure still fails the tick.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LOW_BUDGET, withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { PROJECT_CHANGED } from "../../archon-shared/scripts/project-changed.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { GITHUB, takeSnapshot } from "./closure-run.mjs";
import { tickSnapshot } from "./tick-snapshot.mjs";
import { changing, failingSnapshot, READ } from "./testing/failing-snapshot.mjs";
import { github } from "./testing/slow-github.mjs";

// The tick's read of the snapshot through the real closure commands
// (closure-run.mjs) against `reads`, as queue.mjs snapshot makes it.
const readWith = (reads, limits = reads.limits) => (options) =>
  withinBudget(() => takeSnapshot(options, { ...GITHUB, ...reads }), { limits });
const tickIn = (t, read) => {
  const dir = scratch(t, "tick-snapshot-");
  return () => tickSnapshot({ queue: "discovery", repository: "o/r", dir, apply: false }, read);
};

test("a snapshot that was read is the project the tick plans from", (t) => {
  const { ran, reads } = github();
  const read = tickIn(t, readWith(reads))();
  assert.deepEqual(Object.keys(read), ["project"]);
  assert.deepEqual(ran, ["snapshot", "annotate"]);
});

test("a Project that changed during the read ends the tick busy and says why", (t) => {
  const { ran, reads } = changing(62, 63);
  const { busy, ...rest } = tickIn(t, readWith(reads))();
  assert.deepEqual(rest, {});
  assert.deepEqual([busy.state, busy.count], ["busy", 0]);
  assert.ok(busy.reason.startsWith(PROJECT_CHANGED), busy.reason);
  assert.match(busy.reason, /the read found 62 items and the Project reports 63\)/u);
  assert.match(busy.reason, /the next tick reads the Project again$/u);
  assert.deepEqual(ran, ["snapshot"]);
});

test("a short API budget ends the tick busy and says why", (t) => {
  const { ran, reads } = github();
  const short = { remaining: 10, limit: 5000, reset: 0 };
  const read = readWith(reads, () => ({ core: short, graphql: short }));
  const { busy } = tickIn(t, read)();
  assert.deepEqual([busy.state, busy.count], ["busy", 0]);
  assert.ok(busy.reason.startsWith(LOW_BUDGET), busy.reason);
  assert.deepEqual(ran, []);
});

test("Keeps: a snapshot that fails with a refusal or a missing scope still fails the tick", (t) => {
  const line = `${READ}gh: Resource not accessible by personal access token (HTTP 403)`;
  const tick = tickIn(t, readWith(failingSnapshot(line).reads));
  assert.throws(tick, (error) => error.name !== "ProjectChanged" && error.stderr.includes("HTTP 403"));
});
