import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { UNASKED, heldPark, stuckPark, waitingPark, waitPark } from "./ask.mjs";
import { busyWith, classify, heldElsewhere, readinessOf, worktreeBranches } from "./queue.mjs";
import { pickRoot, routeRoot, waitingRoots } from "./route.mjs";
import { specQuestion } from "./spec.mjs";
import { issue, item, REPO } from "./testing/fake-project.mjs";

const { REFINED_BODY } = await importDodGuard("lib", "refined-body.test-support.mjs");
const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

// A Backlog root, a Todo root with no refined body, and an In Progress root
// with an open pull request: one root for each queue.
const snapshot = {
  repository: REPO,
  defaultBranch: "main",
  today: "2026-11-23",
  items: [item(1, "Backlog"), item(2, "Todo"), item(3, "In Progress")],
  issues: [issue(1), issue(2), issue(3)],
  pullRequests: [],
  branches: [{ name: "codex/3-x", openPullRequest: true }],
};

test("classify keeps what the queues route on from dod-guard's classifier", () => {
  const { groups, missingEvidence, branches } = classify(snapshot);
  assert.deepEqual(missingEvidence, []);
  assert.deepEqual(branches, snapshot.branches);
  assert.deepEqual(
    groups.map(({ rootIssueNumber, kind, status }) => [rootIssueNumber, kind, status]),
    [
      [1, "eligible", "Backlog"],
      [2, "needs-refinement", null],
      [3, "in-progress", "In Progress"],
    ],
  );
});

test("each queue takes its own root from one classified snapshot", () => {
  const classified = classify(snapshot);
  const read = (verdict) => () => [verdict];
  const pull = (marker) => ({
    number: 70,
    isCrossRepository: false,
    reviews: { pageInfo: { hasNextPage: false }, nodes: marker ? [{ databaseId: 1, body: marker }] : [] },
  });
  // The merge queue owns a root from the moment its draft exists, review or no review.
  const unreviewed = readinessOf(classified, read(pull("")));
  assert.equal(pickRoot("refine", classified, unreviewed).issue, 2);
  assert.equal(pickRoot("build", classified, unreviewed).issue, null);
  assert.equal(pickRoot("merge", classified, unreviewed).issue, 3);
  const reviewed = readinessOf(classified, read(pull("<!-- dod-guard:review-pr head=abc1234 recommendation=APPROVE -->")));
  assert.equal(pickRoot("build", classified, reviewed).issue, null);
  assert.equal(pickRoot("merge", classified, reviewed).issue, 3);
  const noPull = readinessOf(classified, () => []);
  assert.equal(pickRoot("build", classified, noPull).issue, 3, "with no pull request the build queue keeps it");
  assert.equal(pickRoot("merge", classified, noPull).issue, null);
});

// #480 on 2026-11-25: refinement corrected its plan and moved it back to
// Todo, with three commits on its pushed branch and no pull request. The
// classifier held it, no queue took it, and it held back every Todo root.
const stalled = (fields = {}) => ({
  ...snapshot,
  items: [item(5, "Todo")],
  issues: [{ ...issue(5), body: REFINED_BODY, ...fields }],
  branches: [{ name: "codex/5-wait-helper", openPullRequest: false }],
});

test("the build queue resumes a Todo root that already has work on its branch", () => {
  const classified = classify(stalled());
  const [five] = classified.groups;
  assert.deepEqual([five.kind, five.status, five.unfinishedBranch, five.unfinishedTodo], ["hold", null, true, true]);
  assert.equal(pickRoot("build", classified, new Map()).issue, 5);
  const routed = routeRoot("build", classified, new Map(), [], 5);
  assert.equal(routed.action, "next-ticket");
  assert.match(routed.reason, /^Todo, with work already pushed: issue #5 has unfinished delivery branch codex\/5-wait-helper/u);
});

// The classifier stops at the branch and reads nothing after it, so the
// branch alone must not decide: a park, an open blocker, or a plan next-ticket
// cannot read keeps the root held.
test("a Todo root with work on its branch stays held when anything else holds it", () => {
  const park = { id: 70, body: renderParkedRecord({ blocked: "Waits on the owner", unblocksWhen: "the owner answers" }), author_association: "OWNER" };
  const blocker = { repository: REPO, number: 9, state: "open" };
  const held = {
    parked: stalled({ comments: [park] }),
    blocked: stalled({ blockedBy: [blocker] }),
    unrefined: stalled({ body: "" }),
  };
  for (const [why, taken] of Object.entries(held)) {
    const classified = classify(taken);
    assert.equal(classified.groups[0].unfinishedTodo, false, why);
    assert.equal(pickRoot("build", classified, new Map()).issue, null, why);
  }
});

// An issue pbi-discovery-queue filed keeps one marker line per record, and
// refinement keeps them, whether as lines of the body or quoted under a
// spec's `## Request`.
test("the build queue reads a discovery's marker and takes the owner's Todo root first", () => {
  const taken = {
    ...snapshot,
    items: [item(4, "Todo"), item(8, "Todo")],
    issues: [
      { ...issue(4), body: `${REFINED_BODY}\n\n> <!-- pbi-discovery 12/100/0 -->\n` },
      { ...issue(8), body: REFINED_BODY },
    ],
    branches: [],
  };
  const classified = classify(taken);
  assert.deepEqual(
    classified.groups.map(({ rootIssueNumber, kind, discovered }) => [rootIssueNumber, kind, discovered]),
    [
      [4, "eligible", true],
      [8, "eligible", false],
    ],
  );
  assert.equal(pickRoot("build", classified, new Map()).issue, 8);
});

// On 2026-12-05 the build queue started write-off #60, a refined and approved
// spec labelled Effort 13, as one build. The snapshot's `epics` now sends such
// a root to refinement to be split, and the build queue takes the next root.
test("a refined Todo epic goes to refinement, and the build queue takes the next root", () => {
  const taken = {
    ...snapshot,
    items: [item(4, "Todo"), item(8, "Todo")],
    issues: [
      { ...issue(4), body: REFINED_BODY },
      { ...issue(8), body: REFINED_BODY },
    ],
    branches: [],
    epics: [4],
  };
  const classified = classify(taken);

  assert.deepEqual(
    classified.groups.map(({ rootIssueNumber, kind }) => [rootIssueNumber, kind]),
    [
      [4, "needs-refinement"],
      [8, "eligible"],
    ],
  );
  assert.equal(pickRoot("build", classified, new Map()).issue, 8);
  assert.equal(pickRoot("refine", classified, new Map()).issue, 4);
});

// write-off #60 to #63 were split by refine-spec, and dod-guard holds a root
// that replacements supersede even after they close, so nothing closed them.
// Once every replacement is closed the root goes to refinement, which closes it.
test("a split epic whose replacements have all closed goes to refinement", () => {
  const split = { id: 90, body: "## Split into separate issues\n\n<!-- pbi-split -->\n\n- #11\n- #12\n", author_association: "OWNER" };
  const slice = (number, state) => ({
    ...issue(number),
    state,
    state_reason: state === "closed" ? "completed" : null,
    body: "## Implementation notes\n\n### supersedes\n\n```json\n[10]\n```\n",
  });
  const taken = (second) => ({
    ...snapshot,
    items: [item(10, "Backlog"), item(11, "Done"), item(12, second === "closed" ? "Done" : "Todo")],
    issues: [{ ...issue(10), comments: [split] }, slice(11, "closed"), slice(12, second)],
    branches: [],
    epics: [10],
  });
  const rootOf = (classified) => classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === 10);

  const waiting = rootOf(classify(taken("open")));
  assert.equal(waiting.kind, "hold");
  assert.deepEqual(waiting.reasons, ["issue #10 is superseded by #11", "issue #10 is superseded by #12"]);

  const delivered = classify(taken("closed"));
  assert.equal(rootOf(delivered).kind, "needs-refinement");
  assert.equal(pickRoot("refine", delivered, new Map()).issue, 10);

  // Once refine-spec has closed the epic, no queue takes it again.
  const done = taken("closed");
  done.items[0] = item(10, "Done");
  done.issues[0] = { ...done.issues[0], state: "closed", state_reason: "completed" };
  const closed = classify(done);
  assert.notEqual(rootOf(closed)?.kind, "needs-refinement");
  assert.equal(pickRoot("refine", closed, new Map()).issue, null);
});

// On 2026-12-01 to 2026-12-03 write-off #64, #66, #67 and #68 each stopped
// part way through its build, parked or held with commits on its branch. The
// classifier's park comes before its branch check, so none of them counted as
// unfinished, and the build queue started the next Todo root every time.
test("a parked root with its own branch is in flight, and the build queue starts no Todo root behind it", () => {
  const park = { id: 70, body: renderParkedRecord({ blocked: "Spec questions for #5", unblocksWhen: "the owner answers" }), author_association: "OWNER" };
  const branch = { name: "codex/5-boxes", openPullRequest: false };
  const taken = (comments, branches) => ({
    ...snapshot,
    items: [item(5, "In Progress"), item(6, "Todo")],
    issues: [
      { ...issue(5), title: "Sort the boxes", body: REFINED_BODY, comments },
      { ...issue(6), body: REFINED_BODY },
    ],
    branches,
  });
  const parked = classify(taken([park], [branch]));
  const [five, six] = parked.groups;
  assert.deepEqual([five.kind, five.unfinishedBranch, five.inFlight, six.inFlight], ["hold", false, "codex/5-boxes", ""]);
  const picked = pickRoot("build", parked, new Map());
  assert.equal(picked.issue, null);
  // The queue alert reads the root in flight's title and park as they stand, not out of the reason.
  assert.deepEqual(picked.holding, {
    issue: 5,
    title: "Sort the boxes",
    branch: "codex/5-boxes",
    park: { blocked: "Spec questions for #5", unblocksWhen: "the owner answers" },
    others: [],
  });
  assert.equal(six.park, undefined);
  assert.equal(
    picked.reason,
    "Todo roots wait while #5 is in flight on codex/5-boxes with no pull request. #5 waits because issue #5 is parked: Spec questions for #5; unblocks when: the owner answers",
  );

  // With no branch, or with its pull request open, the parked root holds
  // nothing back. An In Progress root the build resumes is under way, not
  // in flight.
  assert.equal(pickRoot("build", classify(taken([park], [])), new Map()).issue, 6);
  assert.equal(classify(taken([park], [{ ...branch, openPullRequest: true }])).groups[0].inFlight, "");
  const resumed = classify(taken([], [branch]));
  assert.deepEqual([resumed.groups[0].kind, resumed.groups[0].inFlight, pickRoot("build", resumed, new Map()).issue], ["in-progress", "", 5]);
});

test("a root in flight whose newest park asks the owner is marked asking, and one Todo root starts beside it", () => {
  const branches = [{ name: "codex/5-boxes", openPullRequest: false }];
  const park = (id, record) => ({ id, body: renderParkedRecord(record), author_association: "OWNER" });
  const asked = waitingPark("Which colour should the boxes be?");
  const taken = (comments) => ({
    ...snapshot,
    items: [item(5, "In Progress"), item(6, "Todo")],
    issues: [
      { ...issue(5), body: REFINED_BODY, comments },
      { ...issue(6), body: REFINED_BODY },
    ],
    branches,
  });
  const asking = classify(taken([park(70, { blocked: asked.blocked, unblocksWhen: asked.unblocks_when })]));
  assert.deepEqual([asking.groups[0].inFlight, asking.groups[0].asking, asking.groups[1].asking], ["codex/5-boxes", true, false]);
  assert.equal(pickRoot("build", asking, new Map()).issue, 6);

  const onIssue = classify(taken([park(70, { blocked: "Which colour should the boxes be?", unblocksWhen: UNASKED })]));
  assert.equal(onIssue.groups[0].asking, true);

  // write-off #142 on 2026-12-12: the workflow gave up on a root after two
  // stops, and only a person deleting that hold ends the wait.
  const gaveUp = stuckPark("it timed out");
  const stuck = classify(taken([park(70, { blocked: gaveUp.blocked, unblocksWhen: gaveUp.unblocks_when })]));
  assert.equal(stuck.groups[0].asking, true);
  assert.equal(pickRoot("build", stuck, new Map()).issue, 6);

  // A first hold is retried by the next build run, so it still holds.
  const first = heldPark("it timed out");
  const retried = classify(taken([park(70, { blocked: first.blocked, unblocksWhen: first.unblocks_when })]));
  assert.equal(retried.groups[0].asking, false);
  assert.equal(pickRoot("build", retried, new Map()).issue, null);

  // A hold that asks no one keeps every Todo root waiting, as before.
  const other = classify(taken([park(70, { blocked: "Spec questions for #5", unblocksWhen: "the owner answers" })]));
  assert.equal(other.groups[0].asking, false);
  assert.equal(pickRoot("build", other, new Map()).issue, null);
});

// dod-guard #1317 and #1318 on 2026-12-06: each was closed by hand after
// another issue's pull request delivered it, and its own branch stayed pushed.
test("a closed root with its own branch left behind is not in flight, and the build queue starts the next Todo root", () => {
  const taken = {
    ...snapshot,
    items: [item(5, "Done"), item(6, "Todo")],
    issues: [
      { ...issue(5), body: REFINED_BODY, state: "closed", state_reason: "completed" },
      { ...issue(6), body: REFINED_BODY },
    ],
    branches: [{ name: "codex/5-boxes", openPullRequest: false }],
  };
  const classified = classify(taken);
  const five = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === 5);
  assert.deepEqual([five.kind, five.inFlight], ["hold", ""]);
  assert.equal(pickRoot("build", classified, new Map()).issue, 6);
});

// Holding back the Todo root that a root in flight waits for would leave
// both waiting for good, so that one root still starts, and no other.
test("the build queue still starts the Todo root that a root in flight waits for", () => {
  const parkOn = (on) => {
    const wait = waitPark(on, "it calls the helper that issue adds");
    return { id: 71, body: renderParkedRecord({ blocked: wait.blocked, unblocksWhen: wait.unblocks_when }), author_association: "OWNER" };
  };
  const taken = (status, five) => ({
    ...snapshot,
    items: [item(5, status), item(7, "Todo"), item(6, "Todo")],
    issues: [{ ...issue(5), body: REFINED_BODY, ...five }, { ...issue(6), body: REFINED_BODY }, { ...issue(7), body: REFINED_BODY }],
    branches: [{ name: "codex/5-boxes", openPullRequest: false }],
  });
  const parked = classify(taken("In Progress", { comments: [parkOn("#6")] }));
  assert.deepEqual([parked.groups[0].inFlight, parked.groups[0].awaits], ["codex/5-boxes", [6]]);
  assert.equal(pickRoot("build", parked, new Map()).issue, 6);
  const blockers = [
    { repository: REPO, number: 6, state: "open" },
    { repository: "o/other", number: 7, state: "open" },
  ];
  const blocked = classify(taken("Todo", { blockedBy: blockers }));
  assert.deepEqual([blocked.groups[0].inFlight, blocked.groups[0].awaits], ["codex/5-boxes", [6]]);
  assert.equal(pickRoot("build", blocked, new Map()).issue, 6);
  const elsewhere = classify(taken("In Progress", { comments: [parkOn("o/other#6")] }));
  assert.deepEqual(elsewhere.groups[0].awaits, [], "a wait on another repository's issue starts nothing here");
  assert.equal(pickRoot("build", elsewhere, new Map()).issue, null);
});

// The refine gate counts what the build queue can take, so it must read the
// classifier's holds: a parked Todo root and a failing Todo body wait, but
// not for build, while a Todo root with work on its branch does. A root
// parked on the owner's spec questions counts apart, whichever way it was
// asked, and a park on any other question does not.
test("waitingRoots reads the classifier's holds and every root's Project status", () => {
  const parkOn = (id, blocked, unblocksWhen) => ({ id, body: renderParkedRecord({ blocked, unblocksWhen }), author_association: "OWNER" });
  const park = parkOn(70, "Waits on the owner", "the owner answers");
  const asked = waitingPark(specQuestion(10, 2));
  const answering = parkOn(71, asked.blocked, asked.unblocks_when);
  const unasked = parkOn(72, specQuestion(11, 1), UNASKED);
  const refined = (number, fields = {}) => ({ ...issue(number), body: REFINED_BODY, ...fields });
  const closed = { ...issue(9), state: "closed", state_reason: "completed" };
  const backlog = [8, 10, 11].map((number) => item(number, "Backlog"));
  const taken = {
    ...snapshot,
    items: [...snapshot.items, item(5, "Todo"), item(6, "Todo"), item(7, "Todo"), ...backlog, item(9, "Done")],
    issues: [
      ...snapshot.issues,
      refined(5),
      refined(6),
      refined(7, { comments: [park] }),
      { ...issue(8), comments: [park] },
      { ...issue(10), comments: [answering] },
      { ...issue(11), comments: [unasked] },
      closed,
    ],
    branches: [...snapshot.branches, { name: "codex/6-x", openPullRequest: false }],
  };
  const classified = classify(taken);
  const statusOf = (number) => classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === number).projectStatus;
  assert.deepEqual([1, 2, 3, 7].map(statusOf), ["Backlog", "Todo", "In Progress", "Todo"]);
  assert.deepEqual(waitingRoots(classified), { build: 2, refine: 2, todo: 4, backlog: 4, answering: 2 });
});

// refine-backlog-item closes a stale, duplicate or obsolete Backlog root as
// not planned and sets it Done. The classifier must read that as complete, or
// the refine queue would stop on a held root nobody looks at.
test("a root refinement closed as not planned is complete once Done, and held until then", () => {
  const closedAs = (status) => {
    const closed = { ...issue(4), state: "closed", state_reason: "not_planned" };
    return classify({ ...snapshot, items: [...snapshot.items, item(4, status)], issues: [...snapshot.issues, closed] });
  };
  const done = closedAs("Done");
  const complete = { action: "stop", issue: 4, reason: "#4 is complete", at: "done" };
  assert.deepEqual(routeRoot("refine", done, new Map(), [], 4), complete);
  const routed = routeRoot("refine", closedAs("Backlog"), new Map(), [], 4);
  assert.deepEqual([routed.action, routed.at], ["stop", "held"]);
  assert.match(routed.reason, /^#4 is held: .*closed as not planned but its Project status is Backlog, not Done/u);
});

test("readinessOf reads only In Progress roots, and only the one asked for", () => {
  const classified = classify(snapshot);
  const asked = [];
  const read = (branch) => {
    asked.push(branch);
    return [];
  };
  assert.deepEqual([...readinessOf(classified, read).keys()], [3]);
  assert.deepEqual([...readinessOf(classified, read, 1).keys()], []);
  assert.deepEqual(asked, ["codex/3-x"]);
});

test("worktreeBranches maps each other worktree's branch to its path", () => {
  const porcelain = [
    "worktree C:/repo\nHEAD 1111\nbranch refs/heads/main",
    "worktree C:/wt/run-1\nHEAD 2222\nbranch refs/heads/codex/5-x",
    "worktree C:/wt/run-2\nHEAD 3333\ndetached",
  ].join("\n\n");
  assert.deepEqual([...worktreeBranches(`${porcelain}\n`, "C:/repo")], [["codex/5-x", "C:/wt/run-1"]]);
  assert.deepEqual([...worktreeBranches(porcelain, "C:/wt/run-1")], [["main", "C:/repo"]]);
  assert.deepEqual(
    [...worktreeBranches(porcelain)],
    [
      ["main", "C:/repo"],
      ["codex/5-x", "C:/wt/run-1"],
    ],
  );
});

// A tick runs in the repository's own checkout and has no worktree of its own
// (worker.mjs), so the checkout it runs in holds its branch like any other
// worktree, and the worker's new worktree cannot take that branch.
test("heldElsewhere counts every worktree of a real repository, the one it is read from too", (t) => {
  const repo = initRepo(t, "pbi-held-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const tree = join(scratch(t, "pbi-held-tree-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "codex/5-x", tree]);
  git(repo, ["switch", "-q", "-c", "codex/7-y"]);
  const toplevel = (cwd) => resolve(git(cwd, ["rev-parse", "--show-toplevel"]));
  const fromRepo = heldElsewhere(repo);
  assert.deepEqual([...fromRepo.keys()].sort(), ["codex/5-x", "codex/7-y"]);
  assert.equal(resolve(fromRepo.get("codex/5-x")), toplevel(tree));
  assert.equal(resolve(fromRepo.get("codex/7-y")), toplevel(repo));
  const fromTree = [...heldElsewhere(tree).keys()].sort();
  assert.deepEqual(fromTree, ["codex/5-x", "codex/7-y"]);
});

test("busyWith counts only other live runs of the same queue", () => {
  const runs = [
    { id: "me", workflow_name: "pbi-build-queue", status: "running" },
    { id: "a", workflow_name: "pbi-build-queue", status: "paused" },
    { id: "b", workflow_name: "pbi-build-queue", status: "completed" },
    { id: "c", workflow_name: "pbi-merge-queue", status: "running" },
  ];
  assert.deepEqual(
    busyWith(runs, "pbi-build-queue", "me").map(({ id }) => id),
    ["a"],
  );
});

// A queue's tick ends once its worker's worktree is built, and the worker goes
// on for hours, so the next tick must find the queue at work in the worker.
test("busyWith counts a queue's live worker run, and no other queue's", () => {
  const runs = [
    { id: "me", workflow_name: "pbi-build-queue", status: "running" },
    { id: "w", workflow_name: "pbi-build-work", status: "running" },
    { id: "done", workflow_name: "pbi-build-work", status: "completed" },
    { id: "other", workflow_name: "pbi-merge-work", status: "running" },
  ];
  assert.deepEqual(
    busyWith(runs, "pbi-build-queue", "me").map(({ id }) => id),
    ["w"],
  );
  assert.deepEqual(
    busyWith(runs, "pbi-merge-queue", "me").map(({ id }) => id),
    ["other"],
  );
});
