// close reads the Project again for a root whose last route did not stop. A
// read that found the Project changed leaves the root unparked for the next
// tick instead of failing the close node (#205). A real read failure still
// fails it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LOW_BUDGET } from "../../archon-shared/scripts/gh-budget.mjs";
import { PROJECT_CHANGED } from "../../archon-shared/scripts/project-changed.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { settleRoot } from "./pbi-close.mjs";
import { readQueue } from "./queue.mjs";
import { changing, failingSnapshot, READ } from "./testing/failing-snapshot.mjs";

// close's settleRoot for #42 on the merge queue, whose Project read goes
// through the real closure commands (closure-run.mjs) against `reads`.
const settleWith = (t, reads) => {
  const dir = scratch(t, "pbi-close-changed-");
  const root = { queue: "merge", repository: "o/r", dir, past: [], number: 42, limit: null, max: 20 };
  const queueOf = (options) => readQueue(options, reads);
  return () => settleRoot(root, { queueOf, failedOf: () => null });
};

test("close leaves #42 unparked and says the Project changed when its read found it changed", (t) => {
  const { ran, reads } = changing(42, 44);
  const settled = settleWith(t, reads)();
  assert.equal(settled.code, 0);
  assert.deepEqual([settled.fields.parked, settled.fields.issue], [false, 42]);
  assert.ok(settled.fields.reason.startsWith(PROJECT_CHANGED), settled.fields.reason);
  assert.match(settled.fields.reason, /the read found 42 items and the Project reports 44\)/u);
  assert.match(settled.fields.reason, /the next tick reads the Project again; the root stays unparked$/u);
  assert.deepEqual(Object.keys(settled.fields).sort(), ["issue", "parked", "reason"]);
  assert.deepEqual(ran, ["snapshot"]);
});

test("Keeps: a snapshot that fails with a refusal or a missing scope still fails close", (t) => {
  const line = `${READ}gh: Resource not accessible by personal access token (HTTP 403)`;
  const settle = settleWith(t, failingSnapshot(line).reads);
  assert.throws(settle, (error) => error.name !== "ProjectChanged" && error.stderr.includes("HTTP 403"));
});

test("Keeps: close leaves #42 unparked and says why when GitHub's API budget is too low to read the Project", (t) => {
  const { ran, reads } = changing(42, 44);
  const short = { remaining: 10, limit: 5000, reset: 0 };
  const settled = settleWith(t, { ...reads, limits: () => ({ core: short, graphql: short }) })();
  assert.equal(settled.code, 0);
  assert.deepEqual([settled.fields.parked, settled.fields.issue], [false, 42]);
  assert.ok(settled.fields.reason.startsWith(LOW_BUDGET), settled.fields.reason);
  assert.match(settled.fields.reason, /the root stays unparked$/u);
  assert.deepEqual(ran, []);
});
