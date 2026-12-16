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
import { gather } from "./collect.mjs";
import { workflowStats } from "./run-stats.mjs";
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

// A worker run is not a queue tick: Archon fails it while it builds the
// worker's worktree, and the tick that started it ends completed
// (GH-4909726975).
const AT = "2026-12-12T20:00:00Z";
const WORKER_A = "33333333-3333-4333-8333-333333333333";
const WORKER_B = "44444444-4444-4444-8444-444444444444";
const WORKER_C = "55555555-5555-4555-8555-555555555555";
const WORKER_D = "66666666-6666-4666-8666-666666666666";

function failedWorker(id, error, workflow = "pbi-build-work") {
  return {
    ...run({ status: "failed", workflow, binding: null, at: AT }),
    id,
    metadata: {
      inputs: {},
      error: `**Error:** ${error}`,
      stop_reason: { reason: "launch_failed" },
    },
  };
}

function digestOf(t, runs) {
  const listing = "archon workflow runs --all --json --verbose";
  const workflows = [{ name: "pbi-build-work" }, { name: "pbi-merge-work" }];
  const archon = fakeRun([
    [`${listing} --open`, ok({ runs: [] })],
    [listing, ok({ runs })],
    ["archon workflow list --json", ok({ workflows })],
    ["archon project list --json", ok({ projects: [] })],
  ]);
  const absent = join(scratch(t, "review-worker-"), NO_NODES);
  const where = { triggersDir: absent, packDir: absent };
  const when = { now: NOW, hours: 24, self: "daily-review-run" };
  return gather({ run: archon.fn, git: runGit, ...where, ...when });
}

test("a worker that gave up for its worktree is no failure", (t) => {
  const timeout = failedWorker(WORKER_A, TIMEOUT);
  const submodule = failedWorker(WORKER_B, SUBMODULE);
  const digest = digestOf(t, [timeout, submodule]);

  assert.deepEqual(digest.failures, []);
  assert.deepEqual(digest.failureGroups, []);
  const [row] = digest.workflows;
  const counts = [row.workflow, row.runs, row.failed, row.setupSkips];
  assert.deepEqual(counts, ["pbi-build-work", 2, 0, 2]);
});

test("a worker that failed another way is still a failure", (t) => {
  const diskFull = failedWorker(WORKER_C, "No space left on device");
  const afterNodes = {
    ...failedWorker(WORKER_D, TIMEOUT, "pbi-merge-work"),
    nodes: [
      node("preflight", { state: "completed" }),
      node("steps", { state: "failed" }),
    ],
  };
  const digest = digestOf(t, [diskFull, afterNodes]);

  const listed = digest.failures.map(({ id }) => id).sort();
  assert.deepEqual(listed, [diskFull.id, afterNodes.id]);
  const rows = digest.workflows.map((row) => [row.workflow, row.failed]);
  assert.deepEqual(rows.sort(), [
    ["pbi-build-work", 1],
    ["pbi-merge-work", 1],
  ]);
  assert.deepEqual(digest.workflows.map((row) => row.setupSkips), [0, 0]);
});
