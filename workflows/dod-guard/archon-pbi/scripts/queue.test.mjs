import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { UNASKED, waitingPark } from "./parks.mjs";
import { classify, readinessOf } from "./queue.mjs";
import { pickRoot, routeRoot, waitingRoots } from "./route.mjs";
import { specQuestion } from "./spec.mjs";
import { issue, item, REPO } from "./testing/fake-project.mjs";
import { snapshot } from "./testing/queue-snapshot.mjs";

const { REFINED_BODY } = await importDodGuard("lib", "refined-body.test-support.mjs");
const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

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
  assert.equal(pickRoot("refine", classified, { readiness: unreviewed }).issue, 2);
  assert.equal(pickRoot("build", classified, { readiness: unreviewed }).issue, null);
  assert.equal(pickRoot("merge", classified, { readiness: unreviewed }).issue, 3);
  const reviewed = readinessOf(classified, read(pull("<!-- dod-guard:review-pr head=abc1234 recommendation=APPROVE -->")));
  assert.equal(pickRoot("build", classified, { readiness: reviewed }).issue, null);
  assert.equal(pickRoot("merge", classified, { readiness: reviewed }).issue, 3);
  const noPull = readinessOf(classified, () => []);
  assert.equal(pickRoot("build", classified, {
    readiness: noPull,
  }).issue, 3, "with no pull request the build queue keeps it");
  assert.equal(pickRoot("merge", classified, { readiness: noPull }).issue, null);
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
  assert.equal(pickRoot("build", classified, { readiness: new Map() }).issue, 5);
  const routed = routeRoot("build", classified, { readiness: new Map(), history: [], issue: 5 });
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
    assert.equal(pickRoot("build", classified, { readiness: new Map() }).issue, null, why);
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
  assert.equal(pickRoot("build", classified, { readiness: new Map() }).issue, 8);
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
  assert.equal(pickRoot("build", classified, { readiness: new Map() }).issue, 8);
  assert.equal(pickRoot("refine", classified, { readiness: new Map() }).issue, 4);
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
  assert.equal(pickRoot("refine", delivered, { readiness: new Map() }).issue, 10);

  // Once refine-spec has closed the epic, no queue takes it again.
  const done = taken("closed");
  done.items[0] = item(10, "Done");
  done.issues[0] = { ...done.issues[0], state: "closed", state_reason: "completed" };
  const closed = classify(done);
  assert.notEqual(rootOf(closed)?.kind, "needs-refinement");
  assert.equal(pickRoot("refine", closed, { readiness: new Map() }).issue, null);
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
  assert.deepEqual(routeRoot("refine", done, { readiness: new Map(), history: [], issue: 4 }), complete);
  const routed = routeRoot("refine", closedAs("Backlog"), { readiness: new Map(), history: [], issue: 4 });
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
