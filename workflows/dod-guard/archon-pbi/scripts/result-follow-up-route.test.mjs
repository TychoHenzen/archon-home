// #162, design decision 2: a follow-up is an issue that names the issue it
// follows, says it changes no code and holds one Measured line with a
// command, and no queue refines or builds one. Each test reads a Project
// snapshot through the real classifier.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./queue.mjs";
import { pickRoot, queueOf, waitingRoots } from "./route.mjs";
import { followUpBody } from "./testing/follow-up-body.mjs";
import { issue, item, REPO } from "./testing/fake-project.mjs";

const none = new Map();

// Roots 1 (an ordinary Backlog issue) and 5 (an ordinary Todo issue) beside
// a follow-up in each Project status a person might file it in.
function board(status) {
  return {
    repository: REPO,
    defaultBranch: "main",
    today: "2026-12-09",
    items: [item(1, "Backlog"), item(5, "Todo"), item(7, status)],
    issues: [issue(1), issue(5), issue(7, { body: followUpBody(), title: "Measured: no pick timeouts (follow-up of #89)" })],
    pullRequests: [],
    branches: [],
  };
}

for (const status of ["Backlog", "Todo"]) {
  test(`Keeps: a follow-up in ${status} is held out of the refine, build and merge queues`, () => {
    const classified = classify(board(status));
    const group = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === 7);
    assert.equal(group.followUp.follows.number, 89);
    assert.equal(queueOf(group), "follow-up");
    for (const queue of ["refine", "build", "merge"]) {
      assert.notEqual(pickRoot(queue, classified, {
        readiness: none,
      }).issue, 7, `the ${queue} queue took the follow-up`);
    }
  });
}

test("a follow-up waits for no queue, and an ordinary root beside it is still taken", () => {
  const classified = classify(board("Todo"));
  assert.deepEqual(waitingRoots(classified), { build: 0, refine: 2, todo: 1, backlog: 1, answering: 0 });
  assert.equal(pickRoot("refine", classified, { readiness: none }).issue, 5);
});

test("a reply on a follow-up does not send it to refinement", () => {
  const input = board("Todo");
  const reply = { id: 9, body: "Please look again.", author_association: "OWNER", created_at: "2026-12-08T10:00:00Z", user: { login: "o" } };
  input.issues[2] = { ...input.issues[2], comments: [reply] };
  const group = classify(input).groups.find(({ rootIssueNumber }) => rootIssueNumber === 7);
  assert.equal(queueOf(group), "follow-up");
});

test("an issue that only mentions a follow-up is an ordinary root", () => {
  const input = board("Todo");
  input.issues[2] = { ...input.issues[2], body: "Follow up on #89 later." };
  const group = classify(input).groups.find(({ rootIssueNumber }) => rootIssueNumber === 7);
  assert.equal(group.followUp, null);
  assert.notEqual(queueOf(group), "follow-up");
});
