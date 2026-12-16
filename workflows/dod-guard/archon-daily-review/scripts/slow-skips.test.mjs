// The daily review counts the ticks a pick that ran out of its own time limit
// cost (#89) apart from the other busy ticks: its machine was too busy, not
// idle.

import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowStats } from "./run-stats.mjs";
import { node, run } from "./testing/runs.mjs";

const LATE =
  "The pick ran out of time: it reached its 8-minute limit at 22:38 UTC " +
  "before it finished reading the Project, so this tick picks nothing and " +
  "the next tick picks again";

// A run whose `name` node printed `output` as its JSON.
const said = (name, output) =>
  run({ nodes: [node(name, { outputPreview: JSON.stringify(output) })] });

test("workflowStats counts the ticks a late pick cost apart", () => {
  const busy = { state: "busy", issue: null };
  const atPick = said("pick", { ...busy, reason: LATE });
  const late = `busy: ${LATE}`;
  const reported = said("report", { ...busy, reason: late, roots: [] });
  const running = "pbi-build-queue is already running (r1)";
  const otherBusy = said("pick", { ...busy, reason: running });

  const [row] = workflowStats([atPick, reported, otherBusy]);

  const counts = [row.slowSkips, row.budgetSkips, row.memorySkips];
  assert.deepEqual([...counts, row.idle, row.failed], [2, 0, 0, 3, 0]);
});

test("workflowStats counts the ticks a lost connection cost apart", () => {
  const reason = "The connection to GitHub was lost, so this tick takes nothing and the next tick tries again";
  const [row] = workflowStats([said("pick", { state: "busy", issue: null, reason })]);
  assert.deepEqual([row.offlineSkips, row.slowSkips, row.setupSkips, row.failed], [1, 0, 0, 0]);
});
