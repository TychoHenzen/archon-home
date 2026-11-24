import assert from "node:assert/strict";
import { test } from "node:test";
import { REROUTES, pendingReroute, resolution, resolvedOf } from "./resolve.mjs";
import { routeRoot } from "./route.mjs";

const decision = {
  blocked: "Implementing #5 stopped on its plan again after refinement had already corrected it once in this run.",
  unblocks_when: "Someone corrects the plan on the issue.",
};
const reroute = (issue, reason, followed = true) => ({ issue, owner: "refine", note: "Fix it.", reason, followed });
const chosen = (extra = {}) => ({
  act: "reroute",
  owner: "refine",
  note: "Task 2's plan leaves out\nsrc/Cards/Deck.cs; add it to its File: lines.",
  question: "",
  reason: "The plan misses a file the change edits.",
  ...extra,
});

test("a valid reroute is kept for the next route, with its direction on one line", () => {
  const out = resolution({ queue: "build", issue: 5, decision, resolved: chosen(), reroutes: [] });
  assert.deepEqual(out, {
    reroute: {
      issue: 5,
      owner: "refine",
      note: "Task 2's plan leaves out src/Cards/Deck.cs; add it to its File: lines.",
      reason: "The plan misses a file the change edits.",
      followed: false,
    },
    problem: "",
  });
});

test("the resolver's own question is asked as it wrote it", () => {
  const resolved = chosen({ act: "ask", owner: "", note: "", question: "Should #5 keep the old API?" });
  assert.deepEqual(resolution({ queue: "build", issue: 5, decision, resolved, reroutes: [] }), {
    ask: "Should #5 keep the old API?",
    problem: "",
  });
});

test("a reroute the queue cannot run, or one with no direction, asks the owner instead", () => {
  const merge = resolution({ queue: "merge", issue: 5, decision, resolved: chosen(), reroutes: [] });
  assert.match(merge.problem, /the refinement stage, which the merge queue does not run/u);
  assert.match(merge.ask, /^Implementing #5 stopped on its plan again/u);
  const silent = resolution({ queue: "build", issue: 5, decision, resolved: chosen({ note: " " }), reroutes: [] });
  assert.match(silent.problem, /gave it no direction/u);
  const odd = resolution({ queue: "build", issue: 5, decision, resolved: chosen({ act: "retry" }), reroutes: [] });
  assert.match(odd.problem, /"retry", which is neither reroute nor ask/u);
});

test("after its tries the root goes to the owner, who hears what was already tried", () => {
  const tried = [reroute(5, "The plan missed a file."), reroute(9, "Other root."), reroute(5, "The plan missed a test.")];
  assert.equal(tried.filter((entry) => entry.issue === 5).length, REROUTES);
  const out = resolution({ queue: "build", issue: 5, decision, resolved: chosen(), reroutes: tried });
  assert.match(out.problem, /already sent #5 back 2 times/u);
  assert.match(
    out.ask,
    / The workflow already tried to fix this itself in this run, and it did not hold: \(1\) The plan missed a file\. \(2\) The plan missed a test\.$/u,
  );
});

test("a resolve node that failed leaves no answer, and the owner is asked the plain question", () => {
  assert.equal(resolvedOf(""), null);
  assert.equal(resolvedOf(".output"), null);
  assert.equal(resolvedOf('{"owner":"refine"}'), null);
  assert.equal(resolvedOf('{"act":"ask"}').act, "ask");
  const out = resolution({ queue: "build", issue: 5, decision, resolved: null, reroutes: [] });
  assert.match(out.ask, /^Implementing #5 .* What would unblock it: Someone corrects the plan on the issue\./u);
  assert.match(out.problem, /no usable answer/u);
});

test("a stage's own question reaches the owner only when the resolver gives no answer", () => {
  const asked = { ...decision, ask: "Rerun the flaky test, or fix it first?" };
  assert.equal(resolution({ queue: "build", issue: 5, decision: asked, resolved: null, reroutes: [] }).ask, asked.ask);
  const fixed = resolution({ queue: "build", issue: 5, decision: asked, resolved: chosen(), reroutes: [] });
  assert.equal(fixed.reroute.owner, "refine");
  assert.equal(fixed.ask, undefined);
});

test("pendingReroute finds the newest reroute for the root that no route has followed", () => {
  const list = [reroute(5, "first"), reroute(5, "second", false), reroute(6, "other", false)];
  assert.equal(pendingReroute(list, 5).reason, "second");
  assert.equal(pendingReroute(list.slice(0, 1), 5), null);
});

const root = (status, kind) => ({
  groups: [{ rootIssueNumber: 5, order: 0, kind, status, reasons: [], unfinishedBranch: false, openPullRequest: true }],
  missingEvidence: [],
});
const planStops = [
  { issue: 5, owner: "next-ticket", outcome: "plan-defect", blocked: "a file is missing" },
  { issue: 5, owner: "refine", outcome: "advanced" },
  { issue: 5, owner: "next-ticket", outcome: "plan-defect", blocked: "a file is missing" },
];

test("a pending reroute wins over the check that would park the root again", () => {
  const todo = root("Todo", "eligible");
  assert.equal(routeRoot("build", todo, new Map(), planStops, 5).action, "park");
  const pending = { owner: "refine", note: "Add src/a.cs to task 2.", reason: "the plan misses a file" };
  assert.deepEqual(routeRoot("build", todo, new Map(), planStops, 5, pending), {
    action: "refine",
    issue: 5,
    reason: "the workflow sent it back to the refinement stage: the plan misses a file",
    note: "Add src/a.cs to task 2.",
  });
});

test("a reroute to an In Progress stage goes through assess, which is told the stage", () => {
  const working = root("In Progress", "in-progress");
  const pending = { owner: "fix-pr-review", note: "Fix GH-3 only.", reason: "the review fix missed GH-3" };
  const routed = routeRoot("build", working, new Map(), [], 5, pending);
  assert.equal(routed.action, "assess");
  assert.equal(routed.note, "Fix GH-3 only. The workflow chose the review fix stage (fix-pr-review) for this step.");
});

test("a root that left the queue stops even with a reroute pending", () => {
  const done = root("Done", "complete");
  const pending = { owner: "refine", note: "x", reason: "y" };
  assert.equal(routeRoot("build", done, new Map(), [], 5, pending).action, "stop");
});
