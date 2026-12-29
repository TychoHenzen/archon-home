import assert from "node:assert/strict";
import { test } from "node:test";
import { capped, discoveryGate, mergeGate, misfit, ownersOf, pickRoot, queueOf, refineGate, routeRoot, settle, waitingRoots } from "./route.mjs";

const group = (rootIssueNumber, kind, status = null, extra = {}) => ({
  rootIssueNumber,
  order: rootIssueNumber,
  kind,
  status,
  reasons: [],
  unfinishedBranch: false,
  openPullRequest: false,
  ...extra,
});
const queue = (groups, missingEvidence = []) => ({ groups, missingEvidence });
const verdicts = (entries = []) => new Map(entries);
const ready = (issue) => [issue, { ready: true, pullRequest: 70, reason: "#70 is reviewed" }];
const notReady = (issue) => [issue, { ready: false, pullRequest: 70, reason: "#70 has no review-pr review" }];

test("queueOf puts each root in exactly one queue by its GitHub state", () => {
  assert.equal(queueOf(group(1, "complete", "Done")), "done");
  assert.equal(queueOf(group(1, "hold")), "held");
  assert.equal(queueOf(group(1, "needs-refinement")), "refine");
  assert.equal(queueOf(group(1, "eligible", "Backlog")), "refine");
  assert.equal(queueOf(group(1, "eligible", "Todo")), "build");
  assert.equal(queueOf(group(1, "in-progress", "In Progress"), false), "build");
  assert.equal(queueOf(group(1, "in-progress", "In Progress"), true), "merge");
  assert.equal(queueOf(group(1, "eligible", "Ready")), "none");
});

test("ownersOf refuses a queue that does not exist", () => {
  assert.throws(() => ownersOf("ship"), /unknown queue ship/u);
  // The build queue stops at the draft; the merge queue reviews, fixes and merges it.
  for (const owner of ["review-pr", "fix-pr-review", "repair-check", "complete-pr"]) {
    assert.ok(!ownersOf("build").includes(owner), owner);
    assert.ok(ownersOf("merge").includes(owner), owner);
  }
});

// A reviewed root whose head moved after the review (a fix, a check repair,
// a merge of the base branch) still belongs to the merge queue: the build queue lets it
// go, and the merge queue sends it to assess, whose fit allows complete-pr
// and refuses review-pr.
// A spec root's build resumes from its own commits and opens its own draft
// pull request, so the build queue sends it straight to next-ticket, even
// In Progress, where a planned root goes to assess.
test("the build queue sends a spec root straight to next-ticket", () => {
  const spec = (status, build = "tdd") => queue([group(5, status === "Todo" ? "eligible" : "in-progress", status, { build })]);
  assert.deepEqual(routeRoot("build", spec("In Progress"), { readiness: verdicts(), history: [], issue: 5 }), {
    action: "next-ticket",
    issue: 5,
    reason: "In Progress, a spec built test first",
  });
  assert.equal(routeRoot("build", spec("Todo"), {
    readiness: verdicts(),
    history: [],
    issue: 5,
  }).reason, "Todo, a spec built test first");
  assert.equal(routeRoot("build", spec("In Progress", "plain"), {
    readiness: verdicts(),
    history: [],
    issue: 5,
  }).reason, "In Progress, a spec built by the plain build");
  assert.equal(routeRoot("build", spec("In Progress", "plan"), {
    readiness: verdicts(),
    history: [],
    issue: 5,
  }).action, "assess");
  const back = { owner: "next-ticket", note: "", reason: "E1's test was wrong" };
  assert.equal(routeRoot("build", spec("In Progress"), {
    readiness: verdicts(),
    history: [],
    issue: 5,
    reroute: back,
  }).action, "next-ticket");
  assert.equal(routeRoot("build", spec("In Progress", "plain"), {
    readiness: verdicts(),
    history: [],
    issue: 5,
    reroute: back,
  }).action, "next-ticket");
  assert.equal(routeRoot("build", spec("In Progress", "plan"), {
    readiness: verdicts(),
    history: [],
    issue: 5,
    reroute: back,
  }).action, "assess");
  const reviewing = queue([group(5, "in-progress", "In Progress", { build: "tdd", openPullRequest: true })]);
  assert.equal(routeRoot("merge", reviewing, {
    readiness: verdicts([ready(5)]),
    history: [],
    issue: 5,
  }).action, "assess");
});

test("a reviewed root with a later commit leaves the build queue for the merge queue", () => {
  const moved = queue([group(5, "in-progress", "In Progress", { openPullRequest: true })]);
  const reviewed = verdicts([ready(5)]);
  assert.deepEqual(routeRoot("build", moved, { readiness: reviewed, history: [], issue: 5 }), {
    action: "stop",
    issue: 5,
    reason: "#5 moved to the merge queue",
    at: "merge",
  });
  assert.equal(routeRoot("merge", moved, { readiness: reviewed, history: [], issue: 5 }).action, "assess");
});

// The shape CardCleaner's queue has: one Todo root that fails refinement and Backlog behind it.
const backlog = queue([
  group(452, "needs-refinement", null, { order: 0, reasons: ["issue #452 has no refined body"] }),
  group(476, "eligible", "Backlog", { order: 1 }),
  group(477, "eligible", "Backlog", { order: 2 }),
]);

test("the refine queue mends a Todo body before new Backlog, and the other queues go idle", () => {
  assert.deepEqual(pickRoot("refine", backlog, {
    readiness: verdicts(),
  }), { issue: 452, reason: "issue #452 has no refined body" });
  const later = queue(backlog.groups.slice(1));
  assert.equal(pickRoot("refine", later, { readiness: verdicts() }).issue, 476);
  assert.deepEqual(pickRoot("build", backlog, {
    readiness: verdicts(),
  }), { issue: null, reason: "no root waits for the build queue" });
  assert.equal(pickRoot("merge", backlog, { readiness: verdicts() }).issue, null);
});

test("the build queue resumes In Progress work first and leaves roots the merge queue holds alone", () => {
  const groups = queue([
    group(1, "eligible", "Todo"),
    group(2, "in-progress", "In Progress"),
    group(3, "in-progress", "In Progress", { openPullRequest: true }),
    group(4, "in-progress", "In Progress", { openPullRequest: true }),
  ]);
  const split = verdicts([notReady(2), ready(3), notReady(4)]);
  assert.equal(pickRoot("build", groups, { readiness: split }).issue, 4);
  assert.equal(pickRoot("merge", groups, { readiness: split }).issue, 3);
  assert.equal(pickRoot("build", queue([group(1, "eligible", "Todo")]), { readiness: verdicts() }).issue, 1);
});

test("the build queue starts the owner's Todo roots before discovery's, whatever their Project order", () => {
  const found = group(1, "eligible", "Todo", { discovered: true });
  const owners = group(7, "eligible", "Todo");
  assert.equal(pickRoot("build", queue([found, owners]), { readiness: verdicts() }).issue, 7);
  assert.equal(pickRoot("build", queue([found, group(8, "eligible", "Todo", { discovered: true })]), {
    readiness: verdicts(),
  }).issue, 1);
  const resumed = group(9, "in-progress", "In Progress", { discovered: true });
  assert.equal(pickRoot("build", queue([owners, resumed]), {
    readiness: verdicts([notReady(9)]),
  }).issue, 9, "started work still resumes first");
  const backlogged = queue([group(2, "eligible", "Backlog", { discovered: true }), group(5, "eligible", "Backlog")]);
  assert.equal(pickRoot("refine", backlogged, {
    readiness: verdicts(),
  }).issue, 2);
});

test("the build queue starts no Todo root while another root is in flight, and names it and why it waits", () => {
  const unfinished = group(9, "hold", null, { unfinishedBranch: true, inFlight: "codex/9-x", reasons: ["codex/9-x has no pull request"] });
  const held = queue([group(1, "eligible", "Todo"), unfinished]);
  assert.deepEqual(pickRoot("build", held, { readiness: verdicts() }), {
    issue: null,
    reason: "Todo roots wait while #9 is in flight on codex/9-x with no pull request. #9 waits because codex/9-x has no pull request",
    // idle.mjs reads how many Todo roots the hold kept back, and which root holds them.
    waiting: 1,
    holding: { issue: 9, title: "", branch: "codex/9-x", park: null, others: [] },
  });
  const park = { blocked: "Spec questions for #4", unblocksWhen: "the owner answers" };
  const parked = group(4, "hold", null, { inFlight: "codex/4-y", title: "Boxes", park, reasons: ["issue #4 is parked: Spec questions for #4; unblocks when: the owner answers"] });
  assert.deepEqual(pickRoot("build", queue([group(1, "eligible", "Todo"), unfinished, parked]), {
    readiness: verdicts(),
  }), {
    issue: null,
    reason:
      "Todo roots wait while #4 is in flight on codex/4-y with no pull request (#9 too). #4 waits because issue #4 is parked: Spec questions for #4; unblocks when: the owner answers",
    waiting: 1,
    // The alert reads the first root in flight's title and park as facts, and the others by number.
    holding: { issue: 4, title: "Boxes", branch: "codex/4-y", park, others: [9] },
  });
  const resumable = queue([...held.groups, group(2, "in-progress", "In Progress")]);
  assert.equal(pickRoot("build", resumable, { readiness: verdicts([notReady(2)]) }).issue, 2);
  assert.equal(pickRoot("refine", queue([group(3, "eligible", "Backlog"), unfinished]), {
    readiness: verdicts(),
  }).issue, 3);
});

// write-off on 2026-12-09 and 2026-12-10: the build queue stood idle for five
// and six hours behind one root that waited for the owner's answer.
test("the build queue starts one Todo root beside a root in flight that waits for the owner's answer, and no third", () => {
  const todo = group(1, "eligible", "Todo");
  const asking = (issue) =>
    group(issue, "hold", null, { inFlight: `codex/${issue}-x`, asking: true, reasons: [`issue #${issue} is parked: a question`] });
  assert.equal(pickRoot("build", queue([todo, asking(4)]), { readiness: verdicts() }).issue, 1);

  const two = pickRoot("build", queue([todo, asking(4), asking(5)]), { readiness: verdicts() });
  assert.deepEqual([two.issue, two.waiting], [null, 1]);
  assert.match(two.reason, /^Todo roots wait while #4 is in flight on codex\/4-x with no pull request \(#5 too\)\. /u);

  // A root in flight for any other reason still holds every Todo root back.
  const held = group(9, "hold", null, { inFlight: "codex/9-x", reasons: ["codex/9-x has no pull request"] });
  assert.equal(pickRoot("build", queue([todo, held]), { readiness: verdicts() }).issue, null);
  assert.equal(pickRoot("build", queue([todo, asking(4), held]), { readiness: verdicts() }).issue, null);
});

// CardCleaner on 2026-12-05: 18 draft pull requests waited for the merge
// queue while the build queue went on starting Todo roots.
test("mergeGate shuts at merge_limit roots waiting for the merge queue, counting no held or unready root", () => {
  const merging = (issue) => group(issue, "in-progress", "In Progress", { openPullRequest: true });
  const roots = queue([merging(2), merging(3), group(4, "in-progress", "In Progress"), group(5, "hold", null, { openPullRequest: true })]);
  const readiness = verdicts([ready(2), ready(3), notReady(4)]);
  assert.equal(
    mergeGate(roots, readiness, 2),
    "Todo roots wait while 2 roots with an open pull request wait for the merge queue, at or above merge_limit 2; " +
      "the build queue starts new work once fewer do",
  );
  assert.equal(mergeGate(roots, readiness, 3), "");
});

test("a shut merge gate holds back every Todo root, an awaited one too, and still resumes the rest of the build queue's work", () => {
  const wait = mergeGate(queue([group(2, "in-progress", "In Progress")]), verdicts([ready(2)]), 1);
  const todo = queue([group(1, "eligible", "Todo"), group(2, "in-progress", "In Progress")]);
  assert.deepEqual(pickRoot("build", todo, { readiness: verdicts([ready(2)]), wait }), { issue: null, reason: wait });
  assert.equal(pickRoot("build", todo, { readiness: verdicts([ready(2)]) }).issue, 1);

  const resumed = queue([...todo.groups, group(3, "in-progress", "In Progress", { order: 9 })]);
  assert.equal(pickRoot("build", resumed, { readiness: verdicts([ready(2), notReady(3)]), wait }).issue, 3);
  const branchOnly = group(4, "hold", null, { unfinishedBranch: true, unfinishedTodo: true });
  assert.equal(pickRoot("build", queue([...todo.groups, branchOnly]), {
    readiness: verdicts([ready(2)]),
    wait,
  }).issue, 4);

  const blocker = group(6, "eligible", "Todo");
  const inFlight = group(9, "hold", null, { inFlight: "codex/9-x", awaits: [6], reasons: ["issue #9 is blocked by #6"] });
  const both = pickRoot("build", queue([blocker, inFlight]), { readiness: verdicts(), wait });
  assert.deepEqual([both.issue, both.waiting], [null, 1]);
  assert.match(both.reason, /^Todo roots wait while #9 is in flight on codex\/9-x .* Todo roots wait while 1 roots with an open pull request/u);
  assert.equal(pickRoot("build", queue([blocker, inFlight]), { readiness: verdicts() }).issue, 6);
});

test("a Todo root held only by its own unfinished branch is build work, ranked with In Progress work that has no pull request", () => {
  const reasons = ["issue #9 has unfinished delivery branch codex/9-x without an open pull request"];
  const todo = group(9, "hold", null, { unfinishedBranch: true, unfinishedTodo: true, reasons, order: 5 });
  assert.equal(queueOf(todo), "build");
  assert.equal(queueOf({ ...todo, unfinishedTodo: false }), "held");
  assert.equal(pickRoot("build", queue([group(1, "eligible", "Todo"), todo]), { readiness: verdicts() }).issue, 9);
  const ahead = group(2, "in-progress", "In Progress", { order: 1 });
  assert.equal(pickRoot("build", queue([todo, ahead]), { readiness: verdicts([notReady(2)]) }).issue, 2);
  const withPull = group(3, "in-progress", "In Progress", { order: 9, openPullRequest: true });
  assert.equal(pickRoot("build", queue([todo, withPull]), { readiness: verdicts([notReady(3)]) }).issue, 3);
  assert.deepEqual(routeRoot("build", queue([todo]), { readiness: verdicts(), history: [], issue: 9 }), {
    action: "next-ticket",
    issue: 9,
    reason: `Todo, with work already pushed: ${reasons[0]}`,
  });
});

test("a queue leaves a root whose branch another worktree holds, and says so when that leaves it idle", () => {
  const groups = queue([
    group(3, "in-progress", "In Progress", { order: 0, openPullRequest: true }),
    group(4, "in-progress", "In Progress", { order: 1, openPullRequest: true }),
  ]);
  const split = verdicts([ready(3), ready(4)]);
  const held = new Map([["codex/3-x", "C:/wt/build-run"]]);
  assert.equal(pickRoot("merge", groups, { readiness: split, held }).issue, 4);
  const both = new Map([...held, ["codex/4-y", "C:/wt/other"]]);
  assert.deepEqual(pickRoot("merge", groups, { readiness: split, held: both }), {
    issue: null,
    reason: "#3's branch codex/3-x is checked out in C:/wt/build-run until the run there closes or that worktree is removed",
  });
  assert.equal(pickRoot("merge", groups, { readiness: split, held: new Map([["codex/30-z", "C:/wt/x"]]) }).issue, 3);
});

test("a queue the classifier could not sort says why instead of going quietly idle", () => {
  const unread = queue([], ["target repository identity missing"]);
  assert.match(pickRoot("refine", unread, {
    readiness: verdicts(),
  }).reason, /^held: .*target repository identity missing/u);
});

test("routeRoot stops once the root has left this queue", () => {
  const groups = queue([group(5, "in-progress", "In Progress")]);
  assert.deepEqual(routeRoot("build", groups, { readiness: verdicts([ready(5)]), history: [], issue: 5 }), {
    action: "stop",
    issue: 5,
    reason: "#5 moved to the merge queue",
    at: "merge",
  });
  const parked = queue([group(5, "hold", null, { reasons: ["issue #5 is parked: a; unblocks when: b"] })]);
  const held = routeRoot("merge", parked, { readiness: verdicts(), history: [], issue: 5 });
  assert.deepEqual([held.reason, held.at], ["#5 is held: issue #5 is parked: a; unblocks when: b", "held"]);
  const complete = routeRoot("merge", queue([group(5, "complete", "Done")]), {
    readiness: verdicts(),
    history: [],
    issue: 5,
  });
  assert.deepEqual([complete.reason, complete.at], ["#5 is complete", "done"]);
  const missing = routeRoot("build", queue([], ["issue missing"]), { readiness: verdicts(), history: [], issue: 5 });
  assert.deepEqual([missing.reason, missing.at], ["#5 is not a root in the queue: issue missing", "missing"]);
});

test("routeRoot sends an In Progress root to assess with the readiness facts", () => {
  const groups = queue([group(5, "in-progress", "In Progress")]);
  assert.deepEqual(routeRoot("merge", groups, { readiness: verdicts([ready(5)]), history: [], issue: 5 }), {
    action: "assess",
    issue: 5,
    reason: "#70 is reviewed",
  });
  assert.equal(routeRoot("build", groups, {
    readiness: verdicts([notReady(5)]),
    history: [],
    issue: 5,
  }).action, "assess");
});

test("routeRoot refines a root once, then parks it if it still waits for refinement", () => {
  const groups = queue([group(4, "eligible", "Backlog")]);
  assert.deepEqual(routeRoot("refine", groups, {
    readiness: verdicts(),
    history: [],
    issue: 4,
  }), { action: "refine", issue: 4, reason: "Backlog" });
  const again = routeRoot("refine", groups, {
    readiness: verdicts(),
    history: [{ issue: 4, owner: "refine", outcome: "advanced" }],
    issue: 4,
  });
  assert.equal(again.action, "park");
  assert.match(again.blocked, /still does not pass the refinement check: Backlog\.$/u);
});

test("routeRoot refines a Todo root once after step-plan-missing and parks on the second", () => {
  const todo = queue([group(3, "eligible", "Todo")]);
  const missing = { issue: 3, owner: "next-ticket", outcome: "step-plan-missing" };
  const refined = { issue: 3, owner: "refine", outcome: "advanced" };
  assert.equal(routeRoot("build", todo, { readiness: verdicts(), history: [], issue: 3 }).action, "next-ticket");
  assert.equal(routeRoot("build", todo, { readiness: verdicts(), history: [missing], issue: 3 }).action, "refine");
  assert.equal(routeRoot("build", todo, {
    readiness: verdicts(),
    history: [missing, refined],
    issue: 3,
  }).action, "next-ticket");
  assert.equal(routeRoot("build", todo, {
    readiness: verdicts(),
    history: [missing, refined, missing],
    issue: 3,
  }).action, "park");
});

test("routeRoot sends an In Progress root's plan defect to refine, and parks it where refine cannot run", () => {
  const working = queue([group(3, "eligible", "In Progress")]);
  const defect = { issue: 3, owner: "next-ticket", outcome: "plan-defect", blocked: "task-3 leaves out new/a.cs" };
  const replan = routeRoot("build", working, { readiness: verdicts(), history: [defect], issue: 3 });
  assert.equal(replan.action, "refine");
  assert.match(replan.reason, /plan-defect; correct only what this names: task-3 leaves out new\/a\.cs/u);
  const refined = { issue: 3, owner: "refine", outcome: "advanced" };
  assert.equal(routeRoot("build", working, {
    readiness: verdicts(),
    history: [defect, refined],
    issue: 3,
  }).action, "assess");
  const again = routeRoot("build", working, { readiness: verdicts(), history: [defect, refined, defect], issue: 3 });
  assert.equal(again.action, "park");
  assert.match(again.blocked, /stopped on its plan again after refinement had already corrected it/u);
  const merging = queue([group(3, "in-progress", "In Progress")]);
  const stuck = routeRoot("merge", merging, { readiness: verdicts([ready(3)]), history: [defect], issue: 3 });
  assert.equal(stuck.action, "park");
  assert.match(stuck.blocked, /the merge queue cannot re-plan an issue: task-3 leaves out new\/a\.cs/u);
});

// The verdict handoff.mjs gives #492's handoff after refinement moved two CI
// rows out of its planned matrix.
const STALE = {
  stale: true,
  handoff: 7149088286,
  tip: "8b715e48061e787a998b8e683e3b24a502b0e0af",
  remainder: ["acceptance matrix: M9 has non-passing status unverified", "acceptance matrix: missing passing acceptance row for AC-7"],
};
const unread = () => assert.fail("the route must not read the handoff here");

test("routeRoot sends an In Progress root whose handoff no longer matches the issue to implementation", () => {
  const working = queue([group(492, "in-progress", "In Progress")]);
  const routed = routeRoot("build", working, {
    readiness: verdicts([notReady(492)]),
    history: [],
    issue: 492,
    handoffOf: () => STALE,
  });
  assert.equal(routed.action, "next-ticket");
  assert.equal(routed.issue, 492);
  assert.match(routed.reason, /handoff no longer matches the issue/u);
  assert.match(routed.note, /handoff comment 7149088286 names the branch tip 8b715e48/u);
  assert.match(routed.note, /M9 has non-passing status unverified; acceptance matrix: missing passing acceptance row for AC-7/u);
  assert.match(routed.note, /Rebuild the handoff for this head from the issue's current planned acceptance matrix/u);
});

test("routeRoot parks a root whose handoff still does not match after implementation rebuilt it", () => {
  const working = queue([group(492, "in-progress", "In Progress")]);
  const rebuilt = { issue: 492, owner: "next-ticket", outcome: "advanced" };
  const routed = routeRoot("build", working, {
    readiness: verdicts(),
    history: [rebuilt],
    issue: 492,
    handoffOf: () => STALE,
  });
  assert.equal(routed.action, "park");
  assert.match(routed.blocked, /rebuilt the handoff for #492 in this run, and it still does not match the issue/u);
  assert.match(routed.unblocks_when, /^Someone compares/u);
  const reviewed = { issue: 492, owner: "review-pr", outcome: "advanced" };
  assert.equal(routeRoot("build", working, {
    readiness: verdicts(),
    history: [rebuilt, reviewed],
    issue: 492,
    handoffOf: () => STALE,
  }).action, "next-ticket");
});

test("routeRoot goes to assess when the handoff matches or the check gives no verdict", () => {
  const working = queue([group(5, "in-progress", "In Progress")]);
  assert.equal(routeRoot("build", working, {
    readiness: verdicts(),
    history: [],
    issue: 5,
    handoffOf: () => ({ stale: false }),
  }).action, "assess");
  assert.equal(routeRoot("build", working, {
    readiness: verdicts(),
    history: [],
    issue: 5,
    handoffOf: () => null,
  }).action, "assess");
});

test("routeRoot reads the handoff only where assess would otherwise run", () => {
  assert.equal(routeRoot("build", queue([group(3, "eligible", "Todo")]), {
    readiness: verdicts(),
    history: [],
    issue: 3,
    handoffOf: unread,
  }).action, "next-ticket");
  assert.equal(routeRoot("refine", queue([group(4, "eligible", "Backlog")]), {
    readiness: verdicts(),
    history: [],
    issue: 4,
    handoffOf: unread,
  }).action, "refine");
  const working = queue([group(5, "in-progress", "In Progress")]);
  assert.equal(routeRoot("build", working, {
    readiness: verdicts([ready(5)]),
    history: [],
    issue: 5,
    handoffOf: unread,
  }).action, "stop");
  const reroute = { issue: 5, owner: "submit-draft-pr", note: "post it", reason: "r", followed: false };
  assert.equal(routeRoot("build", working, {
    readiness: verdicts(),
    history: [],
    issue: 5,
    reroute,
    handoffOf: unread,
  }).action, "assess");
  const defect = { issue: 5, owner: "next-ticket", outcome: "plan-defect", blocked: "a check runs only on a pull request" };
  assert.equal(routeRoot("build", working, {
    readiness: verdicts(),
    history: [defect],
    issue: 5,
    handoffOf: unread,
  }).action, "refine");
});

test("misfit names the queue, the owner assess chose and why", () => {
  const { blocked, unblocks_when: unblocksWhen } = misfit("build", 5, { owner: "complete-pr", reason: "reviewed" });
  assert.match(blocked, /puts #5 in the build queue, .* picked the merge stage, which the build queue never runs\. Its reason: reviewed/u);
  assert.match(unblocksWhen, /^Someone checks the pull request, .* and settles which reading is right\.$/u);
});

test("capped parks a root the run still holds after its last step", () => {
  assert.deepEqual(capped("build", { action: "stop", issue: 5, reason: "#5 moved to the merge queue" }, {
    steps: 20,
  }), {
    park: false,
  });
  const decision = capped("build", { action: "assess", issue: 5 }, { steps: 20, max: 20 });
  assert.equal(decision.park, true);
  assert.match(decision.blocked, /used all 20 of its steps on #5, and the issue still waits for the next-step choice stage\./u);
});

test("capped says a step failed when the run ended before its step limit", () => {
  const decision = capped("build", { action: "fix-pr-review", issue: 5, reason: "GH-2 is open" }, {
    steps: 3,
    max: 20,
  });
  assert.equal(decision.park, true);
  assert.equal(
    decision.blocked,
    "A step of the build queue's run failed on #5 after 3 finished steps, " +
      "and the issue still waits for the review fix stage (GH-2 is open).",
  );
  assert.match(decision.unblocks_when, /^Someone reads the run's log to find the step that failed/u);
});

// write-off #141 on 2026-12-11: the hold said only that a step had failed.
test("capped names the step that failed and Archon's error for it when the run's log gives them", () => {
  const failed = { node: "example__check", error: "Bash node 'example__check' timed out after 1200000ms" };
  const decision = capped("build", { action: "next-ticket", issue: 141, reason: "In Progress" }, {
    steps: 1,
    max: 20,
    failed,
  });
  assert.deepEqual([decision.park, decision.named], [true, true]);
  assert.match(
    decision.blocked,
    /^Step example__check of the build queue's run failed on #141: Bash node 'example__check' timed out after 1200000ms\. The run had finished 1 steps, and the issue still waits for /u,
  );
  assert.equal(decision.unblocks_when, "Someone fixes what made example__check fail.");
  // A run that used every step failed in none, whatever its log holds.
  assert.equal(capped("build", { action: "assess", issue: 5 }, { steps: 20, max: 20, failed }).named, undefined);
});

test("settle parks a blocked step with its reasons on one line each", () => {
  const step = { issue: 3, owner: "fix-pr-review", outcome: "blocked", blocked: "a\nb", unblocks_when: "" };
  const decision = settle(step, []);
  assert.equal(decision.park, true);
  assert.equal(decision.blocked, "a b");
  assert.match(decision.unblocks_when, /^Someone reads the run's log .* and clears it\.$/u);
});

test("settle parks the same stage advancing the same root twice in a row", () => {
  const step = { issue: 3, owner: "fix-pr-review", outcome: "advanced" };
  assert.equal(settle(step, [{ ...step }]).park, true);
  assert.equal(settle(step, [{ ...step, owner: "review-pr" }]).park, false);
  assert.equal(settle(step, [{ ...step, issue: 4 }]).park, false);
});

test("settle distinguishes a new failed PR head from repeating a repair at the same head", () => {
  const prior = { issue: 37, owner: "repair-check", outcome: "advanced", pull_request: 68, head_sha: "a".repeat(40) };
  const advanced = { ...prior, head_sha: "b".repeat(40) };
  assert.equal(settle(advanced, [prior]).park, false);
  assert.equal(settle(advanced, [prior, advanced]).park, true);
  assert.equal(settle({ ...advanced, pull_request: 69 }, [prior]).park, true);
  assert.equal(settle({ ...advanced, head_sha: "" }, [prior]).park, true);
});

test("settle lets a stage that ran with new direction advance after its own earlier advance", () => {
  const plain = { issue: 3, owner: "fix-pr-review", outcome: "advanced", note: "" };
  const directed = { ...plain, note: "Fix GH-2 by moving the guard into the loader." };
  assert.equal(settle(directed, [{ ...plain }, { ...plain }]).park, false);
  assert.equal(settle(plain, [{ ...plain }, { ...directed }]).park, true);
});

test("settle leaves a root refinement closed unparked, so the next route finds it complete", () => {
  const step = { issue: 5, owner: "refine", outcome: "closed", blocked: "", unblocks_when: "" };
  assert.deepEqual(settle(step, []), { park: false });
  assert.deepEqual(settle(step, [{ ...step }]), { park: false });
});

test("settle parks a root whose stage left work behind, naming the kept commit", () => {
  const step = { issue: 3, owner: "next-ticket", outcome: "advanced" };
  const decision = settle(step, [], { sha: "abc123", branch: "codex/3-x" });
  assert.equal(decision.park, true);
  assert.match(decision.blocked, /^The implementation stage stopped on #3 .* saved them as commit abc123 on branch codex\/3-x\.$/u);
});


// CardCleaner on 2026-11-26: Todo held 29 roots, 22 of them ready for build
// and the rest parked or held. Each root here stands for one of those kinds.
const waitingQueue = queue([
  group(1, "eligible", "Todo", { projectStatus: "Todo" }),
  group(2, "eligible", "Todo", { projectStatus: "Todo" }),
  group(3, "hold", null, { projectStatus: "Todo", unfinishedBranch: true, unfinishedTodo: true }),
  group(4, "hold", null, { projectStatus: "Todo", reasons: ["issue #4 is parked"] }),
  group(5, "needs-refinement", null, { projectStatus: "Todo" }),
  group(6, "eligible", "Backlog", { projectStatus: "Backlog" }),
  group(7, "hold", null, { projectStatus: "Backlog", reasons: ["issue #7 is parked"] }),
  group(8, "in-progress", "In Progress", { projectStatus: "In Progress" }),
  group(9, "complete", "Done", { projectStatus: "Done" }),
]);

test("waitingRoots counts what each queue can take, and every open Todo and Backlog root apart", () => {
  assert.deepEqual(waitingRoots(waitingQueue), { build: 3, refine: 2, todo: 5, backlog: 2, answering: 0 });
  assert.deepEqual(waitingRoots(queue([])), { build: 0, refine: 0, todo: 0, backlog: 0, answering: 0 });
});

test("refineGate shuts at todo_limit ready Todo roots, naming both counts, and opens one below", () => {
  assert.equal(
    refineGate(waitingQueue, 3),
    "Todo roots ready for the build queue: 3 of 5 in Todo (2 held or failing refinement), " +
      "and 0 waiting for the owner's answers to their spec questions, at or above todo_limit 3; refinement waits until fewer are ready",
  );
  assert.equal(refineGate(waitingQueue, 4), "");
});

// Each refine run on the spec flow can park a new spec on the owner's
// questions, and a parked root is no Todo root ready for build, so without
// counting those the owner's questions would pile up however many wait.
test("refineGate counts the specs waiting for the owner's answers with the ready Todo roots", () => {
  const waiting = (number) => group(number, "hold", null, { projectStatus: "Backlog", awaitingAnswers: true, reasons: [`issue #${number} is parked`] });
  const asking = queue([...waitingQueue.groups, waiting(10)]);
  assert.equal(waitingRoots(asking).answering, 1);
  assert.match(refineGate(asking, 4), /: 3 of 5 in Todo .*and 1 waiting for the owner's answers to their spec questions, at or above todo_limit 4;/u);
  assert.equal(refineGate(asking, 5), "");
  const done = { ...waiting(11), kind: "complete" };
  assert.equal(waitingRoots(queue([done])).answering, 0, "a closed root waits for nothing");
});

// A Todo row of parked roots and failing bodies must not shut the gate: the
// refine queue mends those bodies, and the build queue can take none of them.
test("refineGate stays open when only held or failing Todo roots wait", () => {
  const stuck = queue(waitingQueue.groups.filter(({ rootIssueNumber }) => [4, 5].includes(rootIssueNumber)));
  assert.equal(refineGate(stuck, 1), "");
  assert.equal(pickRoot("refine", stuck, { readiness: verdicts() }).issue, 5);
});

test("discoveryGate counts the roots both queues can take, and leaves held roots out", () => {
  assert.equal(
    discoveryGate(waitingQueue, 5),
    "Roots waiting for the refine or build queue: 5 (2 for refinement, 3 for build; " +
      "held ones left out of 2 in Backlog and 5 in Todo), at or above waiting_limit 5; " +
      "discoveries wait in their comments until fewer do",
  );
  assert.equal(discoveryGate(waitingQueue, 6), "");
});

test("the default discovery backlog limit blocks 16 eligible roots and allows 15", () => {
  const eligible = (count) =>
    queue(Array.from({ length: count }, (_, index) => group(index + 1, "eligible", "Todo")));
  assert.match(discoveryGate(eligible(16), 16), /at or above waiting_limit 16/u);
  assert.equal(discoveryGate(eligible(15), 16), "");
});
