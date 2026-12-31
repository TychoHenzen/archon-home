import assert from "node:assert/strict";
import { test } from "node:test";
import { holdIssue } from "./hold.mjs";
import { REENTRY_DELAY } from "./review-plan-retry.mjs";
import { holdsReviewReentry } from "./review-reentry-holds.mjs";
import { classify, at, target, tick } from "./review-plan-retry-test-support.mjs";
import { fakeIssue } from "./testing/fake-issue.mjs";
import { sweep } from "./reask.mjs";

const fake = () => {
  const hub = fakeIssue();
  hub.deps.reviewReentryBlock = () => "";
  return hub;
};

test("unrelated workers do not hold this root; a same-root worker does", () => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const worker = {
    id: "worker",
    workflow_name: "pbi-merge-work",
    status: "paused",
    metadata: { inputs: { issue: "99" } },
  };
  const now = REENTRY_DELAY;
  const active = (runs) => (_repository, issue) =>
    holdsReviewReentry({ runs, repository: "o/r", issue, now });
  const same = { ...worker, metadata: { inputs: { issue: "42" } } };
  assert.deepEqual(tick(hub, now, { reviewBlocked: active([same]) }).later, [42]);
  const incoming = { id: "tick", workflow_name: "pbi-merge-queue", status: "running" };
  assert.equal(
    holdsReviewReentry({
      runs: [{ ...incoming, started_at: new Date(now - 1000).toISOString() }],
      repository: "o/r",
      issue: 42,
      now,
    }),
    true,
  );
  assert.equal(
    holdsReviewReentry({
      runs: [{ ...incoming, started_at: new Date(0).toISOString() }],
      repository: "o/r",
      issue: 42,
      now,
    }),
    false,
  );
  assert.deepEqual(tick(hub, now, { reviewBlocked: active([worker]) }).retried, [42]);
});

test("a fresh owner question or replacement park blocks stale release", () => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const plan = classify(hub);
  const ownerQuestion = {
    id: "ask",
    workflow_name: "pbi-ask",
    status: "paused",
    metadata: { inputs: { repository: "o/r", issue: "42" } },
  };
  const apply = (runs) => sweep(
    {
      plan,
      repository: "o/r",
      cwd: ".",
      deadline: 9e9,
      reviewBlocked: (repository, issue) =>
        holdsReviewReentry({ runs, repository, issue }),
    },
    { ...hub.deps, now: () => REENTRY_DELAY },
  );
  assert.deepEqual(apply([ownerQuestion]).later, [42]);
  hub.deps.park({ action: "unpark" });
  hub.deps.park({
    action: "park",
    blocked: "Waiting for a dependency",
    unblocksWhen: "Dependency closes",
  });
  assert.deepEqual(apply([]).later, [42]);
  assert.equal(hub.comments.filter(({ body }) => body.includes("pbi-review-plan-reentry")).length, 0);
});
