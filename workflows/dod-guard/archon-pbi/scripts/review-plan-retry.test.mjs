import assert from "node:assert/strict";
import { test } from "node:test";
import { holdIssue } from "./hold.mjs";
import { reaskPlan, sweep } from "./reask.mjs";
import { REENTRY_DELAY, retryableReviewPlan } from "./review-plan-retry.mjs";
import { fakeIssue, parksOn, post } from "./testing/fake-issue.mjs";
import { RETRIED, STUCK } from "./parks.mjs";

const at = { repository: "o/r", issue: 42, reason: "Retry the reviewed branch from a fresh planner" };
const artifact = {
  owner: "review-pr",
  blocked: "the plan was refused 3 times: The review plan's scanner lists are refused; question omitted S6",
};
const classify = (hub, reviewBusy = false) => reaskPlan({
  groups: [{ rootIssueNumber: 42 }],
  issues: [{ number: 42, state: "open", comments: hub.comments }],
  asking: new Set(),
  reviewBusy,
});
const tick = (hub, now, reviewBusy = false, overrides = {}) => sweep(
  { plan: classify(hub, reviewBusy), repository: at.repository, cwd: ".", deadline: 9e9 },
  { ...hub.deps, now: () => now, ...overrides },
);

test("a previous build retry does not exhaust review planning's one delayed retry", () => {
  const hub = fakeIssue();
  post(hub, RETRIED);
  holdIssue({ ...at, reviewPlan: retryableReviewPlan(artifact) }, hub.deps);
  assert.deepEqual(tick(hub, REENTRY_DELAY - 1).later, [42]);
  assert.deepEqual(tick(hub, REENTRY_DELAY, true).retried, []);
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY).retried, [42]);
  holdIssue({ ...at, reviewPlan: true }, hub.deps);
  assert.ok(parksOn(hub)[0].blocked.startsWith(STUCK));
  assert.deepEqual(tick(hub, REENTRY_DELAY * 2).stuck, [42]);
});

test("records retry before exact park deletion and does not reserve twice", () => {
  const hub = fakeIssue();
  holdIssue({ ...at, reviewPlan: true }, hub.deps);
  assert.equal(tick(hub, REENTRY_DELAY, false, { drop: () => { throw Error("offline"); } }).problems.length, 1);
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY).retried, [42]);
  assert.equal(hub.comments.filter(({ body }) => body.includes("pbi-review-plan-reentry")).length, 1);
});

test("does not grant the extra retry to acceptance failures or owner questions", () => {
  assert.equal(retryableReviewPlan({ ...artifact, blocked: "required check failed" }), false);
  assert.equal(retryableReviewPlan({ ...artifact, question: "Approve access?" }), false);
});
