import assert from "node:assert/strict";
import { join } from "node:path";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { project } from "./testing/fake-project.mjs";
import { test } from "node:test";
import { holdIssue } from "./hold.mjs";
import { reaskPlan, sweep } from "./reask.mjs";
import { REENTRY_DELAY, retryableReviewPlan, reviewReentryBlock } from "./review-plan-retry.mjs";
import { fakeIssue, parksOn, post } from "./testing/fake-issue.mjs";
import { holdsReviewReentry, reviewReaskOf } from "./reask-tick.mjs";
import { pendingRetry } from "./retry.mjs";
import { RETRIED, STUCK } from "./parks.mjs";

const at = { repository: "o/r", issue: 42, reason: "Retry the reviewed branch from a fresh planner" };
const target = { number: 75, head: "a".repeat(40) };
const fake = () => {
  const hub = fakeIssue();
  hub.deps.reviewReentryBlock = () => "";
  return hub;
};
const artifact = {
  owner: "review-pr",
  blocked: "the plan was refused 3 times: The review plan's scanner lists are refused; question omitted S6",
};
const classify = (hub, reviewBusy = false) => reaskPlan({
  groups: [{ rootIssueNumber: 42 }],
  issues: [{ number: 42, state: "open", comments: hub.comments }],
  asking: new Set(),
  reviewBlocked: () => reviewBusy,
});
const tick = (hub, now, reviewBusy = false, overrides = {}) => sweep(
  { plan: classify(hub, reviewBusy), repository: at.repository, cwd: ".", deadline: 9e9, reviewBlocked: overrides.reviewBlocked ?? (() => reviewBusy) },
  { ...hub.deps, now: () => now, ...overrides },
);

test("a previous build retry does not exhaust review planning's one delayed retry", () => {
  const hub = fake();
  post(hub, RETRIED);
  holdIssue({ ...at, reviewPlan: retryableReviewPlan(artifact) && target }, hub.deps);
  assert.deepEqual(tick(hub, REENTRY_DELAY - 1).later, [42]);
  assert.deepEqual(tick(hub, REENTRY_DELAY, true).retried, []);
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY).retried, [42]);
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  assert.ok(parksOn(hub)[0].blocked.startsWith(STUCK));
  assert.deepEqual(tick(hub, REENTRY_DELAY * 2).stuck, [42]);
});

test("records retry before exact park deletion and does not reserve twice", () => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  assert.equal(tick(hub, REENTRY_DELAY, false, { drop: () => { throw Error("offline"); } }).problems.length, 1);
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY).retried, [42]);
  assert.equal(hub.comments.filter(({ body }) => body.includes("pbi-review-plan-reentry")).length, 1);
});

test("does not grant the extra retry to acceptance failures or owner questions", () => {
  assert.equal(retryableReviewPlan({ ...artifact, blocked: "required check failed" }), false);
  assert.equal(retryableReviewPlan({ ...artifact, question: "Approve access?" }), false);
});

test("continuously busy unrelated workers do not hold this root; a same-root worker does", () => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const worker = { id: "worker", workflow_name: "pbi-merge-work", status: "paused", metadata: { inputs: { issue: "99" } } };
  const now = REENTRY_DELAY;
  const active = (runs) => (_repository, issue) => holdsReviewReentry(runs, "o/r", issue, now);
  const same = { ...worker, metadata: { inputs: { issue: "42" } } };
  assert.deepEqual(tick(hub, now, false, { reviewBlocked: active([same]) }).later, [42]);
  const incoming = { id: "tick", workflow_name: "pbi-merge-queue", status: "running" };
  assert.equal(holdsReviewReentry([{ ...incoming, started_at: new Date(now - 1000).toISOString() }], "o/r", 42, now), true);
  assert.equal(holdsReviewReentry([{ ...incoming, started_at: new Date(0).toISOString() }], "o/r", 42, now), false);
  assert.deepEqual(tick(hub, now, false, { reviewBlocked: active([worker]) }).retried, [42]);
});

test("reruns a stale snapshot safely, preserving both independent retry budgets and direction", () => {
  const hub = fake();
  post(hub, RETRIED);
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const stale = classify(hub);
  const apply = () => sweep({ plan: stale, repository: "o/r", cwd: ".", deadline: 9e9, reviewBlocked: () => false },
    { ...hub.deps, now: () => REENTRY_DELAY });
  assert.deepEqual(apply().retried, [42]);
  assert.deepEqual(apply().later, [42]);
  assert.equal(hub.comments.filter(({ body }) => body.includes(RETRIED)).length, 1);
  assert.match(pendingRetry(hub.comments, "pbi-bot", 42).note, /Retry the reviewed branch/u);
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  assert.equal(hub.comments.filter(({ body }) => body.includes(RETRIED)).length, 1);
  assert.deepEqual(tick(hub, REENTRY_DELAY * 2).stuck, [42]);
});

test("a fresh owner question or replacement park blocks release from a stale snapshot", () => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const plan = classify(hub);
  const ownerQuestion = { id: "ask", workflow_name: "pbi-ask", status: "paused", metadata: { inputs: { repository: "o/r", issue: "42" } } };
  const apply = (runs) => sweep({ plan, repository: "o/r", cwd: ".", deadline: 9e9,
    reviewBlocked: (repo, issue) => holdsReviewReentry(runs, repo, issue) }, { ...hub.deps, now: () => REENTRY_DELAY });
  assert.deepEqual(apply([ownerQuestion]).later, [42]);
  hub.deps.park({ action: "unpark" });
  hub.deps.park({ action: "park", blocked: "Waiting for a dependency", unblocksWhen: "Dependency closes" });
  assert.deepEqual(apply([]).later, [42]);
  assert.equal(hub.comments.filter(({ body }) => body.includes("pbi-review-plan-reentry")).length, 0);
});

test("native dispatch recovery reports due work in preview and releases on real tick despite busy unrelated build", (t) => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const taken = project([42, "In Progress"]);
  taken.issues[0].comments = hub.comments;
  const dir = scratch(t, "review-recovery-");
  const opts = { repository: "o/r", dir, picked: join(dir, "no-preview") };
  const now = () => REENTRY_DELAY;
  const seams = {
    take: () => taken,
    now,
    runs: () => [{ id: "busy-build", workflow_name: "pbi-build-work", status: "running",
      metadata: { inputs: { issue: "99" } } }],
    runSweep: (request) => sweep(request, { ...hub.deps, now }),
  };
  assert.deepEqual(reviewReaskOf({ ...opts, "pick-only": "true" }, seams).due, [42]);
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(reviewReaskOf(opts, seams).retried, [42]);
  assert.equal(parksOn(hub).length, 0);
});

test("the published formal review on any head prevents re-entry", () => {
  const valid = { number: 75, state: "open", base: { repo: { full_name: "o/r" } },
    head: { repo: { full_name: "o/r" }, ref: "codex/42-x", sha: target.head } };
  const views = (reviews) => (args) => JSON.stringify(args.at(-1).includes("reviews?") ? [reviews] : valid);
  assert.equal(reviewReentryBlock("o/r", 42, target, views([])), "");
  assert.match(reviewReentryBlock("o/r", 42, target, views([
    { body: `<!-- dod-guard:review-pr head=${"c".repeat(40)} recommendation=APPROVE -->` },
  ])), /already has its formal review/u);
  assert.match(reviewReentryBlock("o/r", 42, { ...target, head: "b".repeat(40) }, views([])), /moved off the parked head/u);
});
