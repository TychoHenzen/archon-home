import assert from "node:assert/strict";
import { test } from "node:test";
import { continuingReview, reviewProgress } from "./pbi-close.mjs";
import { settle, capped } from "./route-settle.mjs";
import { stepOf } from "./step.mjs";
import { HEAD, formal, root, connection, pull } from "./testing/review-coverage-fixture.mjs";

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
  assert.equal(continuingReview(run, { failed: null, fresh }, () => true), true);
  assert.equal(continuingReview(run, { failed: null, fresh }, () => false), false);
  assert.equal(continuingReview(run, { failed: { node: "repair" }, fresh }, () => true), false);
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
  const unchanged = { ...facts, pulls: [{ ...facts.pulls[0], reviewThreads: connection([root(1), root(2)]) }] };
  assert.equal(reviewProgress(input, () => unchanged), false);
});
