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
  assert.deepEqual(verdict, { ready: false, pullRequest: 70, reason: "#70 has no review-pr review" });
});

test("an unresolved BLOCKER or MAJOR finding keeps the root in the build queue", () => {
  const threads = [thread(11, "**BLOCKER** breaks"), thread(12, "**MAJOR** slow"), thread(13, "**BLOCKER** old", true)];
  const verdict = pullReadiness(pull({ threads }));
  assert.equal(verdict.ready, false);
  assert.equal(verdict.reason, "#70 has unresolved BLOCKER or MAJOR findings: GH-11 GH-12");
});

test("MINOR findings, plain remarks and resolved findings never hold a reviewed pull request", () => {
  const threads = [thread(21, "**MINOR** naming"), thread(22, "could this be shorter?"), thread(23, "**MAJOR** x", true)];
  assert.deepEqual(pullReadiness(pull({ threads })), {
    ready: true,
    pullRequest: 70,
    reason: "#70 is reviewed and nothing BLOCKER or MAJOR is unresolved",
  });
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
