import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowStats } from "./run-stats.mjs";
import { node, run } from "./testing/runs.mjs";

const spent = (usd) => ({ spend: { costUsd: { source: "provider", value: usd } }, node: { kind: "agent" } });

test("workflowStats counts the ticks a low GitHub budget cost, whether the pick or a later step gave up", () => {
  const low = "GitHub's API budget is low (the REST budget has 12 of 5000 left until 15:00 UTC)";
  const atPick = run({ nodes: [node("pick", { outputPreview: `{"state":"busy","issue":null,"reason":"${low}"}` })] });
  const midRun = run({
    nodes: [
      node("pick", { outputPreview: '{"state":"picked","issue":7}' }),
      node("close", { outputPreview: `{\n  "discoveries": 0,\n  "parked": false,\n  "issue": 7,\n  "reason": "${low}"` }),
    ],
  });
  const otherBusy = run({ nodes: [node("pick", { outputPreview: '{"state":"busy","issue":null,"reason":"pbi-build-queue is already running (r1)"}' })] });

  const [row] = workflowStats([atPick, midRun, otherBusy]);

  assert.equal(row.budgetSkips, 2);
  assert.equal(row.idle, 2);
});

test("workflowStats counts the ticks low memory cost apart from the ones a low budget cost", () => {
  const short = "This machine is low on memory (612 MB left of RAM and page file together, below the 1024 MB a queue keeps free), so this tick waits for the next";
  const atPick = run({ nodes: [node("pick", { outputPreview: `{"state":"busy","issue":null,"reason":"${short}"}` })] });
  const reported = run({ nodes: [node("report", { outputPreview: `{"state":"busy","issue":null,"reason":"busy: ${short}","roots":[]}` })] });
  const otherBusy = run({ nodes: [node("pick", { outputPreview: '{"state":"busy","issue":null,"reason":"pbi-build-queue is already running (r1)"}' })] });

  const [row] = workflowStats([atPick, reported, otherBusy]);

  assert.equal(row.memorySkips, 2);
  assert.equal(row.budgetSkips, 0);
});

test("workflowStats counts idle fires apart from fires that worked and names the costliest and slowest leaf nodes", () => {
  const idle = () => run({ workflow: "pbi-merge-queue", binding: "b-merge", nodes: [node("pick", { outputPreview: '{"state":"idle","issue":null}' })] });
  const worked = run({
    workflow: "pbi-merge-queue",
    binding: "b-merge",
    nodes: [
      node("pick", { outputPreview: '{"state":"picked","issue":7}' }),
      // A loop reports every pass's cost; its children show only the last.
      node("steps", { durationMs: 90_000, execution: spent(2) }),
      node("steps.merge", { durationMs: 90_000 }),
      node("steps.review", { durationMs: 2000, execution: spent(1.234) }),
      node("steps.answer", { durationMs: 9_000_000, execution: { node: { kind: "wait" } } }),
    ],
  });
  const [row] = workflowStats([idle(), idle(), worked]);
  assert.equal(row.runs, 3);
  assert.equal(row.idle, 2);
  assert.equal(row.worked, 1);
  assert.equal(row.medianMinutes, 10);
  assert.equal(row.costUsd, 2);
  assert.deepEqual(
    row.heaviest.map(({ node: id, costUsd, totalMinutes }) => [id, costUsd, totalMinutes]),
    [
      ["steps.review", 1.23, 0],
      ["steps", 0.77, null],
      ["steps.merge", 0, 1.5],
      ["pick", 0, 0.1],
    ],
  );
});

test("a queue's report of a pick the API budget refused counts as a budget skip", () => {
  const low = "GitHub's API budget is low (the REST budget has 12 of 5000 left until 15:00 UTC)";
  const skipped = run({
    nodes: [
      node("roots", { outputPreview: `{"discoveries":0,"parked":false,"issue":null,"reason":"busy: ${low}","again":false}` }),
      node("report", { outputPreview: `{"state":"busy","issue":null,"reason":"busy: ${low}","roots":[]}` }),
    ],
  });
  assert.deepEqual([workflowStats([skipped])[0].budgetSkips, workflowStats([skipped])[0].idle], [1, 1]);
});

test("daily review separates repeated holds, recovery and measured tokens for each project", () => {
  const worker = (project, reason) => run({
    workflow: "pbi-merge-work", project, inputs: { issue: "7" },
    nodes: [node("report", { outputPreview: JSON.stringify({ issue: 7, reason }) }),
      node("steps", { execution: { spend: { tokens: { value: { input: 110, output: 10 } } } } })],
  });
  const [row] = workflowStats([worker("a", "#7 is held"), worker("a", "#7 is held"),
    worker("b", "#7 is held"), worker("a", "#7 is complete")], () => []);
  assert.deepEqual(row.delivery, { holds: 3, repeatHolds: 1, recovered: 1, completedRoots: 1,
    reportedTokens: 480, reportedTokensPerCompletion: 480 });
});
