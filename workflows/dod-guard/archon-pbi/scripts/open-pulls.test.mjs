import assert from "node:assert/strict";
import { test } from "node:test";
import { ghPulls } from "./open-pulls.mjs";
import { readinessOf } from "./queue.mjs";

const pull = (number, headRefName, fork = false) => ({
  number,
  headRefName,
  isCrossRepository: fork,
  reviews: { pageInfo: { hasNextPage: false }, nodes: [] },
});

const reply = (nodes, from, size) => {
  const hasNextPage = from + size < nodes.length;
  const pageInfo = { hasNextPage, endCursor: String(from + size) };
  const pullRequests = { pageInfo, nodes: nodes.slice(from, from + size) };
  const data = { repository: { pullRequests } };
  return { status: 0, stdout: JSON.stringify({ data }), stderr: "" };
};

// A GitHub that lists `open` a page at a time and records each request.
function stubGitHub(open, { size = 100, fail = false } = {}) {
  const calls = [];
  const run = (_command, args) => {
    calls.push(args);
    const after = args.find((arg) => arg.startsWith("after="));
    return fail ? { status: 1, stdout: "", stderr: "HTTP 401" } : reply(open, Number(after?.slice(6) ?? 0), size);
  };
  return { calls, run };
}

// `roots` In Progress roots, each with one open pull request of this repository.
function project(roots) {
  const numbers = Array.from({ length: roots }, (_, index) => index + 1);
  const branch = (number) => `codex/${number}-a`;
  return {
    classified: {
      groups: numbers.map((rootIssueNumber) => ({ rootIssueNumber, kind: "in-progress" })),
      branches: numbers.map((number) => ({ name: branch(number), openPullRequest: true })),
    },
    open: numbers.map((number) => pull(100 + number, branch(number))),
  };
}

const spent = (roots, only = null) => {
  const { classified, open } = project(roots);
  const github = stubGitHub(open);
  const verdicts = readinessOf(classified, ghPulls("o/r", github.run), only);
  return { verdicts, requests: github.calls.length };
};

test("a whole read spends the same requests on readiness for 1 root as for 12", () => {
  const [one, twelve] = [spent(1), spent(12)];
  assert.equal(one.verdicts.size, 1);
  assert.equal(twelve.verdicts.size, 12);
  assert.ok([...twelve.verdicts.values()].every((verdict) => verdict.ready));
  assert.equal(one.requests, 1);
  assert.equal(twelve.requests, 1);
});

test("a fork's pull request and another branch's are left out of a root's verdict", () => {
  const { classified, open } = project(3);
  const extra = [pull(200, "codex/2-a", true), pull(201, "codex/9-other")];
  const github = stubGitHub([...open, ...extra], { size: 2 });
  const verdicts = readinessOf(classified, ghPulls("o/r", github.run));
  assert.deepEqual([...verdicts.values()].map((verdict) => verdict.pullRequest), [101, 102, 103]);
});

test("more open pull requests than one page holds are read page by page, never per branch", () => {
  const { classified, open } = project(12);
  const github = stubGitHub(open, { size: 5 });
  assert.equal(readinessOf(classified, ghPulls("o/r", github.run)).size, 12);
  assert.equal(github.calls.length, 3);
  assert.ok(github.calls.every((args) => !args.some((arg) => arg.startsWith("branch="))));
});

test("a read limited to one root checks only that root", () => {
  const { verdicts, requests } = spent(12, 4);
  assert.deepEqual([...verdicts.keys()], [4]);
  assert.equal(requests, 1);
});

test("a whole read with no delivery branch to check spends no request", () => {
  const github = stubGitHub([]);
  const classified = { groups: [{ rootIssueNumber: 1, kind: "in-progress" }], branches: [] };
  assert.equal(readinessOf(classified, ghPulls("o/r", github.run)).get(1).ready, false);
  assert.equal(github.calls.length, 0);
});

test("a failed read of the pull requests throws", () => {
  const { classified } = project(2);
  const read = ghPulls("o/r", stubGitHub([], { fail: true }).run);
  assert.throws(() => readinessOf(classified, read), /gh could not read the open pull requests of o\/r: HTTP 401/u);
});
