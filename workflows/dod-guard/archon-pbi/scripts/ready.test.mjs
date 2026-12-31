import assert from "node:assert/strict";
import { test } from "node:test";
import { pullReadiness, readiness } from "./ready.mjs";

const MARKER = "<!-- dod-guard:review-pr head=abc1234 recommendation=REQUEST_CHANGES -->\n## dod-guard review";
const page = (nodes, hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const thread = (id, body, isResolved = false) => ({
  isResolved,
  comments: { nodes: [{ databaseId: id, body, pullRequestReview: { databaseId: 900 } }] },
});
const pull = ({
  number = 70,
  reviews = [{ databaseId: 900, body: MARKER }],
  threads = [],
  more = false,
  fork = false,
} = {}) => ({
  number,
  isCrossRepository: fork,
  reviews: page(reviews, more),
  reviewThreads: page(threads),
});

// The merge queue takes over the moment the draft exists (owner,
// 2026-12-01): it runs the one review, its fix and the merge.
test("an open pull request with no review yet is merge-queue work", () => {
  const verdict = pullReadiness(pull({ reviews: [{ databaseId: 1, body: "looks good" }] }));
  assert.deepEqual(verdict, {
    ready: true,
    pullRequest: 70,
    reason: "#70 is open and has no review-pr review yet",
    reviewed: false,
  });
});

// Unresolved threads are the merge queue's fix stage now, so they no longer
// hold the root in the build queue.
test("unresolved threads leave the root in the merge queue, marked reviewed", () => {
  const threads = [thread(11, "**BLOCKER** breaks"), thread(12, "could this be shorter?")];
  assert.deepEqual(pullReadiness(pull({ threads })), {
    ready: true,
    pullRequest: 70,
    reason: "#70 is open and is reviewed",
    reviewed: true,
  });
});

// The owner wants one review, one fix pass, then the merge. The review's
// marker names the head it read (abc1234); the fix and the base-branch merge
// after it moved the head, and the root still counts as reviewed.
test("a review of an older head still counts after a fix or merge commit", () => {
  assert.equal(pullReadiness(pull()).reviewed, true);
});

test("a pull request with more than 100 reviews counts as reviewed, so no second review starts", () => {
  const verdict = pullReadiness(pull({ reviews: [{ databaseId: 1, body: "looks good" }], more: true }));
  assert.equal(verdict.reviewed, true);
});

const branches = [
  { name: "codex/5-a", openPullRequest: true },
  { name: "codex/6-a", openPullRequest: false },
  { name: "codex/7-a", openPullRequest: true },
  { name: "codex/7-b", openPullRequest: true },
  { name: "codex/50-x", openPullRequest: true },
];

test("readiness reads only the root's own codex branch with an open pull request", () => {
  const asked = [];
  const read = (branch) => {
    asked.push(branch);
    return [pull({ fork: true, number: 99 }), pull()];
  };
  assert.equal(readiness(5, { branches, readPulls: read }).ready, true);
  assert.deepEqual(asked, ["codex/5-a"]);
  assert.match(readiness(6, { branches, readPulls: read }).reason, /no codex\/6- branch with an open pull request/u);
  assert.match(
    readiness(7, { branches, readPulls: read }).reason,
    /several open delivery branches: codex\/7-a, codex\/7-b/u,
  );
  assert.match(
    readiness(5, { branches, readPulls: () => [] }).reason,
    /0 open pull requests from this repository \(none\)/u,
  );
});
