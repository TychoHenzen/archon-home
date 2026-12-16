import assert from "node:assert/strict";
import { test } from "node:test";
import { failureGroups, failureOf, staleOf } from "./run-entries.mjs";
import { issueOf, issuesOf } from "./run-nodes.mjs";
import { workflowStats } from "./run-stats.mjs";
import { node, run } from "./testing/runs.mjs";

test("failureOf names the deepest failed node and issueOf reads the input or a pick", () => {
  const failed = run({
    status: "failed",
    nodes: [node("steps", { state: "failed", error: "child failed" }), node("steps.root__act", { state: "failed", error: "settle did not run" })],
  });
  assert.deepEqual(failureOf(failed), { node: "steps.root__act", error: "settle did not run", nodeStarted: true });
  assert.equal(issueOf(run({ inputs: { issue: "480" } })), 480);
  assert.equal(issueOf(run({ nodes: [node("pick", { outputPreview: '{"state":"picked","issue":484}' })] })), 484);
  assert.equal(issueOf(run({ nodes: [node("pick", { outputPreview: '{"state":"idle","issue":null}' })] })), null);
});

test("staleOf says why nobody would resume a failed run, and null when someone might", () => {
  const picked = (issue) => [node("pick", { outputPreview: `{"state":"picked","issue":${issue}}` })];
  const failed = run({ status: "failed", nodes: picked(5), at: "2026-11-24T01:00:00Z" });
  const later = run({ status: "completed", nodes: picked(5), at: "2026-11-24T05:00:00Z" });
  const known = { runs: [failed, later], bindings: ["b-build"], installed: ["pbi-build-queue"], issueState: null };
  assert.equal(staleOf(failed, known).kind, "superseded");
  assert.equal(staleOf(failed, { ...known, runs: [failed] }), null);
  const held = run({ status: "completed", at: "2026-11-24T06:00:00Z", nodes: [...picked(5), node("close", { outputPreview: '{"reason":"#5 is held: issue #5 is parked"}' })] });
  assert.equal(staleOf(failed, { ...known, runs: [failed, held] }), null);
  assert.equal(staleOf(failed, { ...known, runs: [failed], issueState: { number: 5, state: "closed" } }).kind, "issue-closed");
  const noIssue = run({ status: "failed", binding: "b-gone" });
  assert.equal(staleOf(noIssue, { ...known, runs: [noIssue] }).kind, "binding-removed");
  const retired = run({ status: "failed", workflow: "old-flow", binding: "b-build" });
  assert.equal(staleOf(retired, { ...known, runs: [retired] }).kind, "workflow-removed");
  // Another project's run on the same issue number is other work.
  const elsewhere = run({ status: "completed", nodes: picked(5), project: "p-other", at: "2026-11-24T05:00:00Z" });
  assert.equal(staleOf(failed, { ...known, runs: [failed, elsewhere] }), null);
});

// A refine run that takes several roots shows its last close at the top, in
// its loop of roots, and its verdict in report. close prints no pick state,
// and report lists issue numbers only, so neither misleads the scan.
test("a refine run that took several roots reads as the last root it took", () => {
  const refine = (verdict, lastClose) =>
    run({
      workflow: "pbi-refine-queue",
      binding: "b-refine",
      at: "2026-11-24T05:00:00Z",
      nodes: [node("preflight", { outputPreview: '{"repository":"o/r"}' }), node("roots", { outputPreview: lastClose }), node("report", { outputPreview: verdict })],
    });
  const failed = run({ workflow: "pbi-refine-queue", binding: "b-refine", status: "failed", at: "2026-11-24T01:00:00Z", nodes: [node("pick", { outputPreview: '{"state":"picked","issue":6}' })] });
  const known = { runs: [failed], bindings: ["b-refine"], installed: ["pbi-refine-queue"], issueState: null };
  // #5 ended held, then the next pick found nothing: not an idle fire, and no work.
  const heldThenIdle = refine(
    '{"state":"picked","issue":5,"reason":"#5 is held: issue #5 is parked: q","roots":[5]}',
    '{"discoveries":0,"parked":false,"issue":null,"reason":"idle: no root waits for the refine queue"}',
  );
  assert.deepEqual([issueOf(heldThenIdle), workflowStats([heldThenIdle])[0].idle], [5, 0]);
  assert.equal(staleOf(failed, { ...known, runs: [failed, heldThenIdle] }), null);
  // #5 ended held and #6 moved on: the run worked #6 and supersedes its failed run.
  const movedOn = refine(
    '{"state":"picked","issue":6,"reason":"#6 moved to the build queue","roots":[5,6]}',
    '{"discoveries":0,"parked":false,"issue":6,"reason":"#6 moved to the build queue"}',
  );
  assert.equal(issueOf(movedOn), 6);
  assert.equal(staleOf(failed, { ...known, runs: [failed, movedOn] }).kind, "superseded");
  // A run that ended before report still names its last root.
  const cut = refine("", '{"discoveries":0,"parked":false,"issue":6,"reason":"#6 moved to the build queue"}');
  assert.equal(issueOf(cut), 6);
});

// The build and merge queues take roots in a loop as the refine queue does.
// A run's report names its last root and lists every root it took, and only
// the last root's reason reaches the top level.
test("a queue run is on the line of every root it worked, but not of the held root it stopped on", () => {
  const failedOn = (issue) =>
    run({ status: "failed", at: "2026-11-24T01:00:00Z", nodes: [node("pick", { outputPreview: `{"state":"picked","issue":${issue}}` })] });
  const [four, five] = [failedOn(4), failedOn(5)];
  const tookTwo = run({
    at: "2026-11-24T05:00:00Z",
    nodes: [
      node("preflight", { outputPreview: '{"repository":"o/r"}' }),
      node("roots", { outputPreview: '{"discoveries":0,"parked":false,"issue":5,"reason":"#5 is held: issue #5 is parked: q","again":true}' }),
      node("report", { outputPreview: '{"state":"picked","issue":5,"reason":"#5 is held: issue #5 is parked: q","roots":[4,5]}' }),
    ],
  });
  const known = { runs: [four, five, tookTwo], bindings: ["b-build"], installed: ["pbi-build-queue"], issueState: null };
  assert.deepEqual(issuesOf(tookTwo), [5, 4]);
  const indented = run({ nodes: [node("report", { outputPreview: '{\n  "state": "picked",\n  "issue": 5,\n  "roots": [\n    4,\n    5\n  ]\n}' })] });
  assert.deepEqual(issuesOf(indented).sort(), [4, 5]);
  assert.equal(staleOf(four, known).kind, "superseded");
  assert.equal(staleOf(five, known), null);
  assert.equal(workflowStats([tookTwo])[0].idle, 0);
});

test("failureGroups puts runs that failed the same way on one line", () => {
  const entry = (id, error) => ({ id, workflow: "pbi-build-queue", node: "steps.root__act", error });
  const groups = failureGroups([
    entry("a", "settle did not run at 3f2a9c1d"),
    entry("b", "settle did not run at 77aa00bc"),
    entry("a", "settle did not run at 3f2a9c1d"),
    entry("c", "something else"),
  ]);
  assert.deepEqual(
    groups.map(({ runs }) => runs),
    [["a", "b"], ["c"]],
  );
});

