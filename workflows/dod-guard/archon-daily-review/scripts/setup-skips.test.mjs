// E4 (archon-home #132): the daily review counts a queue tick that gave up
// because Archon could not build its worker's worktree among the binding's
// completed runs, and also as a tick given up for its worktree, beside the
// ticks given up for low API budget or memory. It is not in the digest's list
// of failed runs. Before the queues built their worktree after the pick, such
// a run failed before its first node, and the review listed it as a failure.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { gaveUp } from "../../archon-shared/scripts/worker.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { gather, workflowStats } from "./review.mjs";
import { fakeRun, ok } from "./testing/fakes.mjs";
import { node, run } from "./testing/runs.mjs";

const NOW = Date.parse("2026-12-12T22:00:00Z");
const TIMEOUT = "Timed out creating workspace. Git repository may be slow or unavailable.";
const SUBMODULE = "Submodule initialization failed. Check credentials and network access to submodule remotes";

// What a queue tick that gave up prints, as Archon's run listing shows it:
// the work node, then the close and the report built from it.
function gaveUpTick({ error, binding = "cardcleaner-pbi-refine-queue", workflow = "pbi-refine-queue", at } = {}) {
  const reason = gaveUp(error, { issue: 549, cleaned: "The half-built worktree C:/w/task-x was removed." });
  const json = (value) => JSON.stringify(value);
  return run({
    workflow,
    binding,
    at,
    nodes: [
      node("pick", { outputPreview: json({ state: "picked", issue: 549, reason: "Todo" }) }),
      node("work", { outputPreview: json({ outcome: "gave-up", issue: 549, run: "w-1", reason }) }),
      node("close", { outputPreview: json({ parked: false, issue: null, reason: `busy: ${reason}`, steps: [] }) }),
      node("report", { outputPreview: json({ state: "busy", issue: null, reason: `busy: ${reason}`, roots: [] }) }),
    ],
  });
}

test("workflowStats counts a tick that gave up for its worktree as completed, idle and a setup skip", () => {
  const [row] = workflowStats([gaveUpTick({ error: TIMEOUT }), gaveUpTick({ error: SUBMODULE })]);
  assert.deepEqual(
    [row.runs, row.completed, row.failed, row.idle, row.worked, row.setupSkips],
    [2, 2, 0, 2, 0, 2],
  );
});

test("workflowStats keeps a setup skip apart from the ticks given up for budget, memory or time", () => {
  const [row] = workflowStats([gaveUpTick({ error: TIMEOUT })]);
  assert.deepEqual([row.budgetSkips, row.memorySkips, row.slowSkips], [0, 0, 0]);
  const memory = run({ nodes: [node("pick", { outputPreview: '{"state":"busy","issue":null,"reason":"This machine is low on memory (612 MB left)"}' })] });
  assert.equal(workflowStats([memory])[0].setupSkips, 0);
});

test("workflowStats does not count a tick that built its worker, or one that took a root and worked", () => {
  const started = run({
    nodes: [
      node("work", { outputPreview: '{"outcome":"started","issue":7,"run":"w-1","reason":"worker run w-1 builds #7 in a worktree of its own"}' }),
      node("report", { outputPreview: '{"state":"picked","issue":7,"reason":"#7 is built by worker run w-1 in a worktree of its own","roots":[7]}' }),
    ],
  });
  const [row] = workflowStats([started]);
  assert.deepEqual([row.setupSkips, row.idle, row.worked], [0, 0, 1]);
});

const NO_NODES = "worktree was never reached";
const failedSetup = (at) => ({
  ...run({ status: "failed", workflow: "pbi-refine-queue", binding: "cardcleaner-pbi-refine-queue", at }),
  metadata: {
    resource_start: { bindingId: "cardcleaner-pbi-refine-queue" },
    inputs: {},
    error: `**Error:** ${TIMEOUT}`,
    stop_reason: { reason: "launch_failed" },
  },
});

test("the digest lists a worktree that failed to build as a failed run, and a tick that gave up for it as a completed one", (t) => {
  const gave = { ...gaveUpTick({ error: SUBMODULE, at: "2026-12-12T20:00:00Z" }), id: "11111111-1111-4111-8111-111111111111" };
  const failed = { ...failedSetup("2026-12-12T21:00:00Z"), id: "22222222-2222-4222-8222-222222222222" };
  const runs = [gave, failed];
  const listing = "archon workflow runs --all --json --verbose";
  const archon = fakeRun([
    [`${listing} --open`, ok({ runs: [] })],
    [listing, ok({ runs })],
    ["archon workflow list --json", ok({ workflows: [{ name: "pbi-refine-queue" }] })],
    ["archon project list --json", ok({ projects: [] })],
  ]);
  const absent = join(scratch(t, "review-setup-"), NO_NODES);
  const digest = gather({ run: archon.fn, git: runGit, triggersDir: absent, packDir: absent, now: NOW, hours: 24, self: "daily-review-run" });

  assert.deepEqual(digest.failures.map(({ id }) => id), [failed.id]);
  const [row] = digest.workflows;
  assert.deepEqual([row.runs, row.completed, row.failed, row.setupSkips], [2, 1, 1, 1]);
});
