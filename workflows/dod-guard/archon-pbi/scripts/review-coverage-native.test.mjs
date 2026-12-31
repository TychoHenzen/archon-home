import assert from "node:assert/strict";
import { test } from "node:test";
import { assess } from "./assess.mjs";
import { continuingReview, reviewProgress } from "./pbi-close.mjs";
import { settle, capped } from "./route-settle.mjs";
import { stepOf } from "./step.mjs";

const HEAD = "a".repeat(40);
const BRANCH = "codex/5-thing";
const marker = `<!-- dod-guard:review-pr head=${HEAD} recommendation=REQUEST_CHANGES -->`;
const formal = { databaseId: 7, body: `${marker}\n<!-- dod-guard:review-pr all-findings=105 -->\n` +
  "Findings: 0 BLOCKER, 3 MAJOR, 102 MINOR. Threads to fix: 105." };
const ordinary = "## Convergence\n\n- Handoff: none, ordinary path\n";
const root = (ordinal, isResolved = false) => ({ id: `thread-${ordinal}`, isResolved, comments: { nodes: [{
  databaseId: ordinal, body: `<!-- dod-guard:review-pr finding=${ordinal} head=${HEAD} -->\nGH-${ordinal}`,
  pullRequestReview: { databaseId: 7 },
}] } });
const connection = (nodes, next = false, cursor = "") => ({ nodes, pageInfo: { hasNextPage: next, endCursor: cursor } });
const first = (resolved) => Array.from({ length: 100 }, (_, i) => root(i + 1, resolved));
const tail = (resolved) => Array.from({ length: 5 }, (_, i) => root(i + 101, resolved));
const reviewPage = Array.from({ length: 99 }, (_, i) => ({ databaseId: i + 8, body: "" }));
const checks = { oid: HEAD, statusCheckRollup: { contexts: connection([{ name: "ci", isRequired: true,
  conclusion: "SUCCESS", status: "COMPLETED" }]) } };
const pull = (resolved, review = formal) => ({ number: 5, isDraft: true, isCrossRepository: false,
  mergeable: "MERGEABLE", headRefOid: HEAD, body: ordinary,
  reviews: connection([review, ...reviewPage], true, "reviews-1"),
  reviewThreads: connection(first(resolved), true, "threads-1") });
const wrapped = (value) => JSON.stringify({ data: { repository: value } });
function route({ resolved = false, review = formal, more = tail(resolved), cursor = null, drift = HEAD } = {}) {
  const calls = [];
  const gh = (args) => {
    const query = args.find((arg) => arg.startsWith("query=")) ?? "";
    if (args[1].includes("matching-refs")) return JSON.stringify([{ ref: `refs/heads/${BRANCH}`, object: { sha: HEAD } }]);
    if (query.includes("pullRequests(")) return wrapped({ pullRequests: { nodes: [pull(resolved, review)] } });
    if (query.includes("page: reviews")) { calls.push("review-page"); return wrapped({ pullRequest: {
      headRefOid: HEAD, page: connection([{ databaseId: 107, body: "" }]),
    } }); }
    if (query.includes("page: reviewThreads")) { calls.push("thread-page"); return wrapped({ pullRequest: {
      headRefOid: drift, page: connection(more, cursor !== null, cursor ?? ""),
    } }); }
    return wrapped({ pullRequest: { commits: { nodes: [{ commit: checks }] } } });
  };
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
  const legacy = { ...formal, body: `${marker}\nFindings: 0 BLOCKER, 3 MAJOR, 7 MINOR. Threads to fix: 3.\n### Minor notes` };
  assert.match(route({ review: legacy, resolved: true }).reason, /unthreaded original findings/u);
});

test("consecutive remediation steps continue only on a strictly smaller provider-read set", () => {
  const raw = { pick: { owner: "fix-pr-review", issue: 5, pull_request: 5, finding_ids: "GH-1 GH-2 GH-3" },
    fix: { outcome: "advanced" } };
  const previous = stepOf(raw);
  const next = stepOf({ ...raw, pick: { ...raw.pick, finding_ids: "GH-3" } });
  assert.equal(settle(next, [previous]).park, false);
  assert.equal(settle(next, [next]).park, true);
  assert.equal(settle({ ...next, pull_request: 8 }, [previous]).park, true);
  assert.equal(settle({ ...next, finding_ids: "GH-4" }, [previous]).park, true);
  const fresh = { action: "assess", issue: 5 };
  const run = { queue: "merge", repository: "o/r", past: [previous, next], number: 5, max: 2 };
  assert.equal(continuingReview(run, null, fresh, () => true), true);
  assert.equal(continuingReview(run, null, fresh, () => false), false);
  assert.equal(continuingReview(run, { node: "repair" }, fresh, () => true), false);
  assert.equal(capped("merge", fresh, { steps: 2, max: 2 }).park, true);
});

test("worker-close continuation requires exact PR/head and an actually reduced unresolved set", () => {
  const last = { pull_request: 5, finding_ids: "GH-1 GH-2" };
  const input = { repository: "o/r", number: 5, last };
  const facts = { branches: [{ sha: HEAD }], pulls: [{ ...pull(false), number: 5,
    reviews: connection([formal]), reviewThreads: connection([root(1, true), root(2)]) }],
    checks: { oid: HEAD, contexts: connection([]) } };
  assert.equal(reviewProgress(input, () => facts), true);
  assert.equal(reviewProgress(input, () => ({ ...facts, branches: [{ sha: "b".repeat(40) }] })), false);
  assert.equal(reviewProgress(input, () => ({ ...facts, pulls: [{ ...facts.pulls[0], number: 6 }] })), false);
  assert.equal(reviewProgress(input, () => ({ ...facts, pulls: [{ ...facts.pulls[0], reviewThreads: connection([root(1), root(2)]) }] })), false);
});
