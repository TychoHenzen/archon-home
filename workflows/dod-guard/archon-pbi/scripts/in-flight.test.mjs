import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { heldPark, stuckPark, UNASKED, waitingPark, waitPark } from "./parks.mjs";
import { classify } from "./queue.mjs";
import { pickRoot } from "./route.mjs";
import { issue, item, REPO } from "./testing/fake-project.mjs";
import { snapshot } from "./testing/queue-snapshot.mjs";

const { REFINED_BODY } = await importDodGuard("lib", "refined-body.test-support.mjs");
const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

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
  const picked = pickRoot("build", parked, { readiness: new Map() });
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
  assert.equal(pickRoot("build", classify(taken([park], [])), { readiness: new Map() }).issue, 6);
  assert.equal(classify(taken([park], [{ ...branch, openPullRequest: true }])).groups[0].inFlight, "");
  const resumed = classify(taken([], [branch]));
  assert.deepEqual([resumed.groups[0].kind, resumed.groups[0].inFlight, pickRoot("build", resumed, {
    readiness: new Map(),
  }).issue], ["in-progress", "", 5]);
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
  assert.equal(pickRoot("build", asking, { readiness: new Map() }).issue, 6);

  const onIssue = classify(taken([park(70, { blocked: "Which colour should the boxes be?", unblocksWhen: UNASKED })]));
  assert.equal(onIssue.groups[0].asking, true);

  // write-off #142 on 2026-12-12: the workflow gave up on a root after two
  // stops, and only a person deleting that hold ends the wait.
  const gaveUp = stuckPark("it timed out");
  const stuck = classify(taken([park(70, { blocked: gaveUp.blocked, unblocksWhen: gaveUp.unblocks_when })]));
  assert.equal(stuck.groups[0].asking, true);
  assert.equal(pickRoot("build", stuck, { readiness: new Map() }).issue, 6);

  // A first hold is retried by the next build run, so it still holds.
  const first = heldPark("it timed out");
  const retried = classify(taken([park(70, { blocked: first.blocked, unblocksWhen: first.unblocks_when })]));
  assert.equal(retried.groups[0].asking, false);
  assert.equal(pickRoot("build", retried, { readiness: new Map() }).issue, null);

  // A hold that asks no one keeps every Todo root waiting, as before.
  const other = classify(taken([park(70, { blocked: "Spec questions for #5", unblocksWhen: "the owner answers" })]));
  assert.equal(other.groups[0].asking, false);
  assert.equal(pickRoot("build", other, { readiness: new Map() }).issue, null);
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
  assert.equal(pickRoot("build", classified, { readiness: new Map() }).issue, 6);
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
  assert.equal(pickRoot("build", parked, { readiness: new Map() }).issue, 6);
  const blockers = [
    { repository: REPO, number: 6, state: "open" },
    { repository: "o/other", number: 7, state: "open" },
  ];
  const blocked = classify(taken("Todo", { blockedBy: blockers }));
  assert.deepEqual([blocked.groups[0].inFlight, blocked.groups[0].awaits], ["codex/5-boxes", [6]]);
  assert.equal(pickRoot("build", blocked, { readiness: new Map() }).issue, 6);
  const elsewhere = classify(taken("In Progress", { comments: [parkOn("o/other#6")] }));
  assert.deepEqual(elsewhere.groups[0].awaits, [], "a wait on another repository's issue starts nothing here");
  assert.equal(pickRoot("build", elsewhere, { readiness: new Map() }).issue, null);
});
