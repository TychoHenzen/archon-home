import assert from "node:assert/strict";
import { test } from "node:test";
import { assess } from "./assess.mjs";
import {
  HEAD, BRANCH, marker, formal, root, connection, tail, checks, pull,
} from "./testing/review-coverage-fixture.mjs";

const wrapped = (value) => JSON.stringify({ data: { repository: value } });
function prPage(headRefOid, page) {
  return wrapped({ pullRequest: { headRefOid, page } });
}

function connectionResponse(query, options, calls) {
  if (query.includes("page: reviews")) {
    calls.push("review-page");
    return prPage(HEAD, connection([{ databaseId: 107, body: "" }]));
  }
  calls.push("thread-page");
  return prPage(options.drift, connection(options.more, options.cursor !== null, options.cursor ?? ""));
}

function ghReading(args, options, calls) {
  const query = args.find((arg) => arg.startsWith("query=")) ?? "";
  if (args[1].includes("matching-refs")) {
    return JSON.stringify([{ ref: "refs/heads/" + BRANCH, object: { sha: HEAD } }]);
  }
  if (query.includes("pullRequests(")) {
    return wrapped({ pullRequests: { nodes: [pull(options.resolved, options.review)] } });
  }
  if (query.includes("page: ")) return connectionResponse(query, options, calls);
  const commits = { nodes: [{ commit: checks }] };
  return wrapped({ pullRequest: { commits } });
}

function route({ resolved = false, review = formal, more = tail(resolved), cursor = null, drift = HEAD } = {}) {
  const calls = [];
  const options = { resolved, review, more, cursor, drift };
  const gh = (args) => ghReading(args, options, calls);
  return { ...assess({ repository: "o/r", issue: "5", build: "plain" }, gh, () => {}), calls };
}

test("105 original findings route together after complete paging, then merge only after all resolve", () => {
  const current = route();
  assert.equal(current.owner, "fix-pr-review");
  assert.equal(current.finding_ids.split(" ").length, 105);
  assert.match(current.finding_ids, /GH-105$/u);
  assert.deepEqual(current.calls, ["review-page", "thread-page"]);
  assert.equal(route({ resolved: true }).owner, "complete-pr");
});

test("missing original finding, duplicate page, repeated cursor and head drift never route to merge", () => {
  assert.match(route({ resolved: true, more: tail(true).slice(0, 4) }).reason, /104 of 105/u);
  assert.match(route({ more: [root(100), ...tail(false)] }).reason, /Duplicate or missing/u);
  assert.match(route({ cursor: "threads-1" }).reason, /Incomplete reviewThreads pagination/u);
  assert.match(route({ drift: "b".repeat(40) }).reason, /head changed/u);
  const legacy = { ...formal, body: `${marker}\n` +
    "Findings: 0 BLOCKER, 3 MAJOR, 7 MINOR. Threads to fix: 3.\n### Minor notes" };
  assert.match(route({ review: legacy, resolved: true }).reason, /unthreaded original findings/u);
});
