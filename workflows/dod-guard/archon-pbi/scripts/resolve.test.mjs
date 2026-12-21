import assert from "node:assert/strict";
import { test } from "node:test";
import { REROUTES, issueRef, pendingReroute, reroutesLeft, resolution, resolvedOf } from "./resolve.mjs";
import { routeRoot } from "./route.mjs";

const decision = {
  issue: 5,
  step: { issue: 5, owner: "next-ticket" },
  blocked: "Implementing #5 stopped on its plan again after refinement had already corrected it once in this run.",
  unblocks_when: "Someone corrects the plan on the issue.",
  question: "",
};
const HELD = /^the implementation stage stopped: Implementing #5 stopped on its plan again/u;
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

test("the resolver's own question is asked as it wrote it, paragraphs and all", () => {
  const written = "#5 cannot finish:\n\n\n(a)  Keep the old API.  \n(b) Drop it.\n\nI recommend (a).";
  const resolved = chosen({ act: "ask", owner: "", note: "", question: written });
  assert.deepEqual(resolution({ queue: "build", issue: 5, decision, resolved, reroutes: [] }), {
    ask: "#5 cannot finish:\n\n(a) Keep the old API.\n(b) Drop it.\n\nI recommend (a).",
    problem: "",
  });
});

// The owner asked on 2026-11-27 that an answer the workflow cannot use is
// never turned into a question: the root is held quietly for the next run.
test("an ask with no question holds the root quietly instead of asking", () => {
  const resolved = chosen({ act: "ask", owner: "", note: "", question: " \n " });
  const out = resolution({ queue: "build", issue: 5, decision, resolved, reroutes: [] });
  assert.equal(out.ask, undefined);
  assert.match(out.hold.reason, HELD);
  assert.match(out.problem, /chose to ask the owner but wrote no question/u);
});

test("the resolver may hold a root, with its own reason or the stage's words", () => {
  const own = chosen({ act: "hold", owner: "", note: "", reason: "GitHub\nreturned 502 on every read." });
  assert.deepEqual(resolution({ queue: "build", issue: 5, decision, resolved: own, reroutes: [] }), {
    hold: { reason: "GitHub returned 502 on every read." },
    problem: "",
  });
  const bare = resolution({ queue: "build", issue: 5, decision, resolved: chosen({ act: "hold", reason: " " }), reroutes: [] });
  assert.match(bare.hold.reason, HELD);
});

test("a reroute the queue cannot run, or one with no direction, holds the root instead of asking", () => {
  const merge = resolution({ queue: "merge", issue: 5, decision, resolved: chosen(), reroutes: [] });
  assert.match(merge.problem, /the refinement stage, which the merge queue does not run/u);
  assert.match(merge.hold.reason, HELD);
  assert.equal(merge.ask, undefined);
  const silent = resolution({ queue: "build", issue: 5, decision, resolved: chosen({ note: " " }), reroutes: [] });
  assert.match(silent.problem, /gave it no direction/u);
  const odd = resolution({ queue: "build", issue: 5, decision, resolved: chosen({ act: "retry" }), reroutes: [] });
  assert.match(odd.problem, /"retry", which is not reroute, wait, move, hold or ask/u);
});

const moving = (extra = {}) =>
  chosen({ act: "move", owner: "", note: "", moves_to: "o/tool", reason: "Every file the fix changes is in the scanner.", ...extra });
const moveTo = (resolved, { takesIssues = (to) => to === "o/tool", reroutes = [] } = {}) =>
  resolution({ queue: "build", repository: "o/r", issue: 5, decision, resolved, reroutes, takesIssues });

// Fourteen issues once waited on the owner for "move it to dod-guard?", a
// question the owner answers the same way every time.
test("a move to another of the owner's repositories is never a question, even with no reroutes left", () => {
  const tried = [reroute(5, "a"), reroute(5, "b")];
  assert.deepEqual(moveTo(moving(), { reroutes: tried }), {
    move: { to: "o/tool", reason: "Every file the fix changes is in the scanner." },
    problem: "",
  });
  assert.equal(moveTo(moving({ reason: " " })).move.reason, "its fix belongs in o/tool");
});

test("a move to no repository, a foreign one, or one that takes no issues holds the root instead", () => {
  const none = moveTo(moving({ moves_to: "the scanner" }));
  assert.match(none.hold.reason, HELD);
  assert.match(none.problem, /named no repository \("the scanner"\)/u);
  assert.match(moveTo(moving({ moves_to: "o/r" })).problem, /the repository it is already in/u);
  assert.match(moveTo(moving({ moves_to: "x/tool" })).problem, /x\/tool, which o does not own/u);
  assert.match(moveTo(moving({ moves_to: "o/fork" })).problem, /o\/fork, which takes no issues/u);
  const unread = moveTo(moving(), {
    takesIssues: () => {
      throw new Error("gh api failed:\nHTTP 502");
    },
  });
  assert.match(unread.problem, /could not read whether o\/tool takes issues: gh api failed: HTTP 502/u);
  assert.equal(moveTo(moving({ moves_to: "o/fork", question: "Move it?" })).ask, undefined, "a move is never a question");
});

const waiting = (extra = {}) =>
  chosen({ act: "wait", owner: "", note: "", waits_on: "#482", reason: "Item 2 builds on the box record #482 adds.", ...extra });
const openOnly = (refs) => (ref) => refs.includes(ref);
const waitFor = (resolved, { isOpen = openOnly(["#482"]), reroutes = [] } = {}) =>
  resolution({ queue: "build", repository: "o/r", issue: 5, decision, resolved, reroutes, isOpen });

// #500 could not be planned until #482 merged, and the only way the resolver
// had to say so was a question.
test("a wait on an open issue holds the root without asking, even with no reroutes left", () => {
  const tried = [reroute(5, "a"), reroute(5, "b")];
  assert.deepEqual(waitFor(waiting(), { reroutes: tried }), {
    wait: { on: "#482", reason: "Item 2 builds on the box record #482 adds." },
    problem: "",
  });
  assert.equal(waitFor(waiting({ waits_on: "O/R#482" })).wait.on, "#482");
});

test("a wait on no issue, on the root itself, or on a closed issue holds the root instead", () => {
  const none = waitFor(waiting({ waits_on: "the box pull request" }));
  assert.match(none.hold.reason, HELD);
  assert.match(none.problem, /named no issue to wait for \("the box pull request"\)/u);
  assert.match(waitFor(waiting({ waits_on: "o/r#5" })).problem, /wait for #5, the issue it stopped on/u);
  assert.match(waitFor(waiting(), { isOpen: openOnly([]) }).problem, /#482, which is already closed/u);
  const unread = waitFor(waiting(), {
    isOpen: () => {
      throw new Error("gh api failed:\nHTTP 502");
    },
  });
  assert.match(unread.problem, /could not read whether #482 is open: gh api failed: HTTP 502/u);
  assert.equal(waitFor(waiting({ question: "Wait for #482?" }), { isOpen: openOnly([]) }).ask, undefined);
});

test("issueRef takes #N or owner/name#N, and shortens the root's own repository to #N", () => {
  assert.equal(issueRef(" #482 ", "o/r"), "#482");
  assert.equal(issueRef("O/R#482", "o/r"), "#482");
  assert.equal(issueRef("o/other#7", "o/r"), "o/other#7");
  for (const bad of ["482", "#0", "#-1", "", "#4 and #5", "https://github.com/o/r/issues/4", undefined]) {
    assert.equal(issueRef(bad, "o/r"), "", String(bad));
  }
});

test("reroutesLeft counts down this root's tries and never goes below zero", () => {
  const tried = [reroute(5, "a"), reroute(9, "b"), reroute(5, "c"), reroute(5, "d")];
  assert.equal(reroutesLeft([], 5), REROUTES);
  assert.equal(reroutesLeft(tried.slice(0, 2), 5), REROUTES - 1);
  assert.equal(reroutesLeft(tried, 5), 0);
  assert.equal(reroutesLeft(tried, 9), REROUTES - 1);
});

// The owner ruled on 2026-12-06 that a pull request gets one review pass.
// A stopped review sent back in the same run is a second whole review, and on
// write-off #124 two of those held the merge queue for hours.
test("a stopped review is never sent back in the same run: it is held so the run moves on", () => {
  const stopped = { ...decision, step: { issue: 5, owner: "review-pr" }, blocked: "review-pr stopped at verify" };
  assert.equal(reroutesLeft([], 5, "review-pr"), 0);
  assert.equal(reroutesLeft([], 5, "fix-pr-review"), REROUTES);
  const resolved = chosen({ owner: "review-pr", note: "Review it again." });
  const out = resolution({ queue: "merge", issue: 5, decision: stopped, resolved, reroutes: [] });
  assert.equal(out.reroute, undefined);
  assert.match(out.problem, /the code review stage runs once per pull request/u);
  assert.match(out.hold.reason, /^the code review stage stopped: review-pr stopped at verify/u);
});

test("a reroute past the limit holds the root for the next run, never with the tries' log reasons", () => {
  const tried = [reroute(5, "The plan missed a file."), reroute(9, "Other root."), reroute(5, "The plan missed a test.")];
  assert.equal(reroutesLeft(tried, 5), 0);
  const out = resolution({ queue: "build", issue: 5, decision, resolved: chosen(), reroutes: tried });
  assert.match(out.problem, /already sent #5 back 2 times/u);
  assert.equal(out.ask, undefined);
  assert.match(out.hold.reason, HELD);
  assert.doesNotMatch(out.hold.reason, /The plan missed a (file|test)/u);
});

test("a resolve node that failed leaves no answer, and the root is held without a question", () => {
  assert.equal(resolvedOf(""), null);
  assert.equal(resolvedOf(".output"), null);
  assert.equal(resolvedOf('{"owner":"refine"}'), null);
  assert.equal(resolvedOf('{"act":"ask"}').act, "ask");
  const out = resolution({ queue: "build", issue: 5, decision, resolved: null, reroutes: [] });
  assert.equal(out.ask, undefined);
  assert.match(out.hold.reason, HELD);
  assert.match(out.problem, /no usable answer/u);
  const silent = resolution({ queue: "build", issue: 5, decision: { ...decision, blocked: " " }, resolved: null, reroutes: [] });
  assert.equal(silent.hold.reason, "the implementation stage stopped and gave no reason");
});

test("a long stage report is kept whole for the log; the hold comment cuts it (ask.mjs heldPark)", () => {
  const long = { ...decision, blocked: "word ".repeat(400) };
  const { reason } = resolution({ queue: "build", issue: 5, decision: long, resolved: null, reroutes: [] }).hold;
  assert.equal(reason, `the implementation stage stopped: ${"word ".repeat(400).trim()}`);
});

// The stage rules let a stage ask only for a permission, a secret, money or a
// forbidden action, and the resolver decides whether that stands. With no
// resolver answer the stage's question waits for the next run's resolver.
test("a stage's own question is never put to the owner without the resolver", () => {
  const asked = { ...decision, question: "Rerun the flaky test,\nor fix it first?" };
  const out = resolution({ queue: "build", issue: 5, decision: asked, resolved: null, reroutes: [] });
  assert.equal(out.ask, undefined);
  assert.match(out.hold.reason, HELD);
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
  assert.equal(routeRoot("build", todo, { readiness: new Map(), history: planStops, issue: 5 }).action, "park");
  const pending = { owner: "refine", note: "Add src/a.cs to task 2.", reason: "the plan misses a file" };
  assert.deepEqual(routeRoot("build", todo, { readiness: new Map(), history: planStops, issue: 5, reroute: pending }), {
    action: "refine",
    issue: 5,
    reason: "the workflow sent it back to the refinement stage: the plan misses a file",
    note: "Add src/a.cs to task 2.",
    chose: "",
  });
});

test("a reroute to an In Progress stage goes through assess, which is told the stage", () => {
  const working = root("In Progress", "in-progress");
  const pending = { owner: "fix-pr-review", note: "Fix GH-3 only.", reason: "the review fix missed GH-3" };
  const routed = routeRoot("build", working, { readiness: new Map(), history: [], issue: 5, reroute: pending });
  assert.equal(routed.action, "assess");
  assert.equal(routed.note, "Fix GH-3 only. The workflow chose the review fix stage (fix-pr-review) for this step.");
  assert.equal(routed.chose, "fix-pr-review");
});

test("a root that left the queue stops even with a reroute pending", () => {
  const done = root("Done", "complete");
  const pending = { owner: "refine", note: "x", reason: "y" };
  assert.equal(routeRoot("build", done, {
    readiness: new Map(),
    history: [],
    issue: 5,
    reroute: pending,
  }).action, "stop");
});
