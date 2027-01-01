import assert from "node:assert/strict";
import { test } from "node:test";
import { holdIssue } from "./hold.mjs";
import { REENTRY_DELAY, retryableReviewPlan } from "./review-plan-retry.mjs";
import { parksOn, post } from "./testing/fake-issue.mjs";
import { fakeIssue } from "./testing/fake-issue.mjs";
import { RETRIED, STUCK } from "./parks.mjs";
import { pendingRetry } from "./retry.mjs";
import { sweep } from "./reask.mjs";
import { at, classify, target, tick } from "./review-plan-retry-test-support.mjs";

const artifact = {
  owner: "review-pr",
  blocked:
    "the plan was refused 3 times: The review plan's scanner lists are refused; question omitted S6",
};
const fake = () => {
  const hub = fakeIssue();
  hub.deps.reviewReentryBlock = () => "";
  return hub;
};

test("a previous build retry does not exhaust review planning's one delayed retry", () => {
  const hub = fake();
  post(hub, RETRIED);
  holdIssue({ ...at, reviewPlan: retryableReviewPlan(artifact) && target }, hub.deps);
  assert.deepEqual(tick(hub, REENTRY_DELAY - 1).later, [42]);
  assert.deepEqual(tick(hub, REENTRY_DELAY, { reviewBusy: true }).retried, []);
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY).retried, [42]);
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  assert.ok(parksOn(hub)[0].blocked.startsWith(STUCK));
  assert.deepEqual(tick(hub, REENTRY_DELAY * 2).stuck, [42]);
});

test("records retry before exact park deletion and does not reserve twice", () => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  assert.equal(
    tick(hub, REENTRY_DELAY, { drop: () => { throw Error("offline"); } }).problems.length,
    1,
  );
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY).retried, [42]);
  assert.equal(hub.comments.filter(({ body }) => body.includes("pbi-review-plan-reentry")).length, 1);
});

test("does not grant the extra retry to acceptance failures or owner questions", () => {
  assert.equal(retryableReviewPlan({ ...artifact, blocked: "required check failed" }), false);
  assert.equal(retryableReviewPlan({ ...artifact, question: "Approve access?" }), false);
});

test("a stale snapshot retry keeps its separate budget and direction", () => {
  const hub = fake();
  post(hub, RETRIED);
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const stale = classify(hub);
  const apply = () => sweep(
    {
      plan: stale,
      repository: "o/r",
      cwd: ".",
      deadline: 9e9,
      reviewBlocked: () => false,
    },
    { ...hub.deps, now: () => REENTRY_DELAY },
  );
  assert.deepEqual(apply().retried, [42]);
  assert.deepEqual(apply().later, [42]);
  assert.equal(hub.comments.filter(({ body }) => body.includes(RETRIED)).length, 1);
  assert.match(pendingRetry(hub.comments, "pbi-bot", 42).note, /Retry the reviewed branch/u);
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  assert.equal(hub.comments.filter(({ body }) => body.includes(RETRIED)).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY * 2).stuck, [42]);
});
