import assert from "node:assert/strict";
import { test } from "node:test";
import { ghPulls, pullReadiness, readiness } from "./ready.mjs";
import { readinessOf } from "./queue.mjs";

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
  assert.equal(readiness(5, branches, read).ready, true);
  assert.deepEqual(asked, ["codex/5-a"]);
  assert.match(readiness(6, branches, read).reason, /no codex\/6- branch with an open pull request/u);
  assert.match(readiness(7, branches, read).reason, /several open delivery branches: codex\/7-a, codex\/7-b/u);
  assert.match(readiness(5, branches, () => []).reason, /0 open pull requests from this repository \(none\)/u);
});

// A GitHub that lists `open` pull requests ten to a page and counts the requests it answers.
function stubGitHub(open, { pageSize = 10, fail = false } = {}) {
  const calls = [];
  const run = (_command, args) => {
    calls.push(args);
    if (fail) {
      return { status: 1, stdout: "", stderr: "HTTP 401" };
    }
    const after = args.find((arg) => arg.startsWith("after="))?.slice("after=".length);
    const from = after === undefined ? 0 : Number(after);
    const nodes = open.slice(from, from + pageSize);
    const more = from + pageSize < open.length;
    const pageInfo = { hasNextPage: more, endCursor: String(from + pageSize) };
    return { status: 0, stdout: JSON.stringify({ data: { repository: { pullRequests: { pageInfo, nodes } } } }), stderr: "" };
  };
  return { calls, run };
}

const withHead = (headRefName, extra) => ({ ...pull(extra), headRefName });

// A Project of `roots` In Progress roots, each with one open pull request from this repository.
function project(roots) {
  const numbers = Array.from({ length: roots }, (_, index) => index + 1);
  return {
    classified: {
      groups: numbers.map((rootIssueNumber) => ({ rootIssueNumber, kind: "in-progress" })),
      branches: numbers.map((number) => ({ name: `codex/${number}-a`, openPullRequest: true })),
    },
    open: numbers.map((number) => withHead(`codex/${number}-a`, { number: 100 + number })),
  };
}

test("a whole read spends the same requests on readiness for 1 root as for 12", () => {
  const spent = (roots) => {
    const { classified, open } = project(roots);
    const github = stubGitHub(open, { pageSize: 100 });
    const verdicts = readinessOf(classified, ghPulls("o/r", github.run));
    assert.equal(verdicts.size, roots);
    assert.ok([...verdicts.values()].every((verdict) => verdict.ready));
    return github.calls.length;
  };
  assert.equal(spent(1), 1);
  assert.equal(spent(12), 1);
});

test("the pull requests are sorted to the same verdicts as a read per branch gave", () => {
  const { classified, open } = project(3);
  const stray = [withHead("codex/2-a", { number: 200, fork: true }), withHead("codex/9-other", { number: 201 })];
  const github = stubGitHub([...open, ...stray], { pageSize: 2 });
  const verdicts = readinessOf(classified, ghPulls("o/r", github.run));
  assert.deepEqual([...verdicts.values()].map((verdict) => verdict.pullRequest), [101, 102, 103]);
  assert.equal(github.calls.length, 3);
});

test("more open pull requests than one page holds are read page by page, not per branch", () => {
  const { classified, open } = project(12);
  const github = stubGitHub(open, { pageSize: 5 });
  const verdicts = readinessOf(classified, ghPulls("o/r", github.run));
  assert.equal(verdicts.size, 12);
  assert.equal(github.calls.length, 3);
  assert.ok(github.calls.every((args) => !args.some((arg) => arg.startsWith("branch="))));
});

test("a read limited to one root still asks for that root's readiness only", () => {
  const { classified, open } = project(12);
  const github = stubGitHub(open, { pageSize: 100 });
  const verdicts = readinessOf(classified, ghPulls("o/r", github.run), 4);
  assert.deepEqual([...verdicts.keys()], [4]);
  assert.equal(github.calls.length, 1);
});

test("a whole read with no delivery branch to check spends no request", () => {
  const github = stubGitHub([]);
  const verdicts = readinessOf({ groups: [{ rootIssueNumber: 1, kind: "in-progress" }], branches: [] }, ghPulls("o/r", github.run));
  assert.equal(verdicts.get(1).ready, false);
  assert.equal(github.calls.length, 0);
});

test("a failed read of the pull requests throws, as the per-branch read did", () => {
  const { classified } = project(2);
  const github = stubGitHub([], { fail: true });
  assert.throws(() => readinessOf(classified, ghPulls("o/r", github.run)), /gh could not read the open pull requests of o\/r: HTTP 401/u);
});
