import assert from "node:assert/strict";
import { test } from "node:test";
import { pullReadiness, readiness } from "./ready.mjs";

const MARKER = "<!-- dod-guard:review-pr head=abc1234 recommendation=REQUEST_CHANGES -->\n## dod-guard review";
const page = (nodes, hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const thread = (id, body, isResolved = false) => ({
  isResolved,
  comments: { nodes: [{ databaseId: id, body, pullRequestReview: { databaseId: 900 } }] },
});
const pull = ({ number = 70, reviews = [{ databaseId: 900, body: MARKER }], threads = [], more = false, fork = false } = {}) => ({
  number,
  isCrossRepository: fork,
  reviews: page(reviews, more),
  reviewThreads: page(threads),
});

test("a pull request with no review-pr review is not merge-ready", () => {
  const verdict = pullReadiness(pull({ reviews: [{ databaseId: 1, body: "looks good" }] }));
  assert.deepEqual(verdict, { ready: false, pullRequest: 70, reason: "#70 has no review-pr review", reviewed: false });
});

// complete-pr refuses to merge while any review thread is open, so a root
// with one is not merge-ready: the merge queue could only stop on it. It
// stays in the build queue, whose fix stage answers or fixes the thread.
test("every unresolved thread keeps the root in the build queue, whoever wrote it", () => {
  const threads = [
    thread(11, "**BLOCKER** breaks"),
    thread(12, "**MINOR** naming"),
    thread(13, "could this be shorter?"),
    { isResolved: false, comments: { nodes: [{ databaseId: 14, body: "CodeQL: uncontrolled path", pullRequestReview: null }] } },
    thread(15, "**MAJOR** old", true),
  ];
  const verdict = pullReadiness(pull({ threads }));
  assert.equal(verdict.ready, false);
  assert.equal(verdict.reason, "#70 has unresolved review threads: GH-11 GH-12 GH-13 GH-14");
  assert.equal(verdict.reviewed, true, "the fix pass follows the one review; it never earns a second");
});

test("an unresolved thread whose first comment cannot be read still blocks", () => {
  const verdict = pullReadiness(pull({ threads: [{ isResolved: false, comments: { nodes: [] } }] }));
  assert.equal(verdict.ready, false);
  assert.equal(verdict.reason, "#70 has unresolved review threads: a thread with no readable comment");
});

test("a reviewed pull request whose threads are all resolved is merge-ready", () => {
  const threads = [thread(21, "**MINOR** naming", true), thread(22, "could this be shorter?", true)];
  assert.deepEqual(pullReadiness(pull({ threads })), {
    ready: true,
    pullRequest: 70,
    reason: "#70 is reviewed and has no unresolved review thread",
    reviewed: true,
  });
});

// The owner wants one review, one fix pass, then the merge. The review's
// marker names the head it read (abc1234); the fix and the base-branch merge
// after it moved the head, and the root still counts as reviewed.
test("a review of an older head still makes the root merge-ready after a fix or merge commit", () => {
  const fixed = [thread(31, "**BLOCKER** breaks", true), thread(32, "**MAJOR** slow", true)];
  const verdict = pullReadiness(pull({ threads: fixed }));
  assert.equal(verdict.ready, true);
  assert.equal(verdict.reviewed, true);
});

test("findings past the first page are not guessed at", () => {
  assert.match(pullReadiness(pull({ more: true })).reason, /were not all read/u);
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
  assert.equal(readiness(5, branches, read).ready, true);
  assert.deepEqual(asked, ["codex/5-a"]);
  assert.match(readiness(6, branches, read).reason, /no codex\/6- branch with an open pull request/u);
  assert.match(readiness(7, branches, read).reason, /several open delivery branches: codex\/7-a, codex\/7-b/u);
  assert.match(readiness(5, branches, () => []).reason, /0 open pull requests from this repository \(none\)/u);
});
