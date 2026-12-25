// What a pick with its own time limit (#89) still does as before: it acts on
// what it just read, the merge queue snapshots around its apply, and a short
// GitHub budget still ends the tick busy.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LOW_BUDGET } from "../../archon-shared/scripts/gh-budget.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { PICK_MS } from "./deadline.mjs";
import { project } from "./testing/fake-project.mjs";
import { github, lateReason, pickOf } from "./testing/slow-github.mjs";

const inTime = () => Date.now() + PICK_MS;

test("Keeps: a pick in time takes its root from what it just read", (t) => {
  const dir = scratch(t, "pbi-in-time-");
  const deadline = inTime();
  const before = github({ state: project([1, "Backlog"], [2, "Backlog"]) });
  const first = pickOf("refine", dir, { reads: before.reads, deadline });
  assert.deepEqual(first, { state: "picked", issue: 1, reason: "Backlog" });
  const after = github({ state: project([2, "Backlog"]) });
  const next = pickOf("refine", dir, { reads: after.reads, deadline });
  assert.deepEqual(next, { state: "picked", issue: 2, reason: "Backlog" });
  assert.deepEqual(after.ran, ["snapshot", "annotate"]);
});

test("Keeps: the next tick can choose after a slow Project read", (t) => {
  const dir = scratch(t, "pbi-next-after-late-");
  const deadline = Date.now() + 300;
  const slow = github({ state: project([1, "Backlog"]), slow: ["snapshot"] });
  const late = pickOf("refine", dir, { reads: slow.reads, deadline });
  assert.deepEqual([late.state, late.issue, late.reason], ["busy", null, lateReason(deadline)]);

  const next = github({ state: project([1, "Backlog"]) });
  const picked = pickOf("refine", dir, { reads: next.reads, deadline: inTime() });
  assert.deepEqual(picked, { state: "picked", issue: 1, reason: "Backlog" });
});

// The commands a merge queue pick ran, with `closes` to apply.
function mergeRan(t, name, { closes = [], preview = false } = {}) {
  const { ran, reads } = github({ closes });
  const picked = pickOf("merge", scratch(t, name), {
    reads,
    deadline: inTime(),
    preview,
  });
  return { ran, picked };
}

test("Keeps: the merge queue's two snapshots around its apply", (t) => {
  const closes = [{ number: 5 }];
  const applied = mergeRan(t, "pbi-merge-apply-", { closes });
  const why = "no root waits for the merge queue";
  const idle = { state: "idle", issue: null, reason: why };
  assert.deepEqual(applied.picked, idle);
  const both = ["snapshot", "plan", "apply", "snapshot", "annotate"];
  assert.deepEqual(applied.ran, both);
  const nothing = mergeRan(t, "pbi-merge-plan-");
  assert.deepEqual(nothing.ran, ["snapshot", "plan", "annotate"]);
  const shown = mergeRan(t, "pbi-merge-preview-", { closes, preview: true });
  assert.deepEqual(shown.ran, ["snapshot", "annotate"]);
});

test("Keeps: a tick short of GitHub budget is busy, reading nothing", (t) => {
  const { ran, reads } = github();
  const core = { remaining: 12, limit: 5000, reset: 1765320000 };
  const graphql = { remaining: 4000, limit: 5000, reset: 0 };
  const limits = () => ({ core, graphql });
  const dir = scratch(t, "pbi-short-");
  const deadline = inTime();
  const busy = pickOf("build", dir, { reads: { ...reads, limits }, deadline });
  const seen = [busy.state, busy.issue, busy.ranOut];
  assert.deepEqual(seen, ["busy", null, undefined]);
  assert.ok(busy.reason.startsWith(LOW_BUDGET), busy.reason);
  assert.deepEqual(ran, []);
});
