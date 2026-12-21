// What a fire that finds nothing to do costs while the merge gate holds the build queue (#168): a change
// that cannot give the queue work costs under 10 GitHub requests, and one that can reads the whole Project.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fire } from "./testing/idle-fire.mjs";
import { readsOf } from "./testing/idle-github.mjs";
import { happen } from "./testing/idle-happen.mjs";
import { snapshotOf } from "./testing/idle-rows.mjs";
import { annotated, BUDGET, GATE, gated, started } from "./testing/idle-worlds.mjs";

const REVIEW = "## Review\n\nNo findings.";

test("E1: a build fire held by the merge gate costs under 10 requests for a comment, a push or a Status move", (t) => {
  const { hub, store, picked, reads: whole } = started(t, gated());
  assert.match(picked.reason, GATE);
  assert.ok(whole > BUDGET, `the first fire reads the whole Project: ${whole} requests`);
  const changes = [
    ["a comment on a root that waits for the merge queue", () => happen.comment(hub, 101, REVIEW)],
    ["a push", () => happen.push(hub)],
    ["the refine queue moving a Backlog root to Todo", () => happen.move(hub, 60, "Todo")],
    ["a comment on a Todo root", () => happen.comment(hub, 50, REVIEW)],
  ];
  for (const [what, make] of changes) {
    make();
    const { dir, picked: idle } = fire(t, "build", hub, store);
    assert.match(idle.reason, GATE, what);
    assert.equal(hub.taken.length, 1, `${what} made the fire read the whole Project`);
    const reads = readsOf(hub);
    assert.ok(reads < BUDGET, `${what} cost ${reads} requests`);
    // The snapshot the fire hands to the build queue's sweep is the one a whole read would take.
    assert.deepEqual(annotated(dir), snapshotOf(hub.state.issues), what);
  }
});

test("E1: the fire asks GitHub the change query and one read of the issue that changed", (t) => {
  const { hub, store } = started(t, gated());
  happen.comment(hub, 101, REVIEW);
  fire(t, "build", hub, store);
  const asked = hub.calls.splice(0).filter((call) => call !== "api rate_limit");
  assert.equal(asked.length, 2);
  assert.match(asked[0], /openPulls: pullRequests/u);
  assert.match(asked[1], /i101: issue\(number: 101\)/u);
  assert.doesNotMatch(asked[1], /i102|i50/u, "only the issue that changed is read");
});

test("E1: a change that opens the merge gate reads the whole Project, and the build queue takes its root", (t) => {
  const { hub, store } = started(t, gated());
  // The merge queue merges #101: its pull request closes, and the issue is closed and Done.
  const merged = { status: "Done", state: "closed", pull: false };
  hub.state.issues = hub.state.issues.map((row) => (row.number === 101 ? { ...row, ...merged } : row));
  hub.state.changed = "2026-12-10T11:00:00Z";
  const { picked } = fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 2);
  assert.equal(picked.issue, 50);
});

test("Keeps: a Status move that gives the queue work is seen, because the classifier decides on it", (t) => {
  const { hub, store } = started(t, gated());
  // A root moved to In Progress with no pull request is work for the build queue while the gate holds its
  // Todo roots back.
  happen.move(hub, 50, "In Progress");
  const { picked } = fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 2);
  assert.equal(picked.issue, 50);
});
