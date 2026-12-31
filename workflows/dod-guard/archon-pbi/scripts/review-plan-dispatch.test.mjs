import assert from "node:assert/strict";
import { join } from "node:path";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { project } from "./testing/fake-project.mjs";
import { test } from "node:test";
import { holdIssue } from "./hold.mjs";
import { REENTRY_DELAY } from "./review-plan-retry.mjs";
import { reviewReentryBlock } from "./review-plan-reentry.mjs";
import { parksOn } from "./testing/fake-issue.mjs";
import { reviewReaskOf } from "./review-reask-tick.mjs";
import { sweep } from "./reask.mjs";
import { at, target } from "./review-plan-retry-test-support.mjs";
import { fakeIssue } from "./testing/fake-issue.mjs";

const fake = () => {
  const hub = fakeIssue();
  hub.deps.reviewReentryBlock = () => "";
  return hub;
};

test("native dispatch previews and releases due work despite an unrelated busy build", (t) => {
  const hub = fake();
  holdIssue({ ...at, reviewPlan: target }, hub.deps);
  const taken = project([42, "In Progress"]);
  taken.issues[0].comments = hub.comments;
  const dir = scratch(t, "review-recovery-");
  const options = { repository: "o/r", dir, picked: join(dir, "no-preview") };
  const now = () => REENTRY_DELAY;
  const seams = {
    take: () => taken,
    now,
    runs: () => [{
      id: "busy-build",
      workflow_name: "pbi-build-work",
      status: "running",
      metadata: { inputs: { issue: "99" } },
    }],
    runSweep: (request) => sweep(request, { ...hub.deps, now }),
  };
  assert.deepEqual(reviewReaskOf({ ...options, "pick-only": "true" }, seams).due, [42]);
  assert.equal(parksOn(hub).length, 1);
  assert.deepEqual(reviewReaskOf(options, seams).retried, [42]);
  assert.equal(parksOn(hub).length, 0);
});

test("the published formal review on any head prevents re-entry", () => {
  const valid = {
    number: 75,
    state: "open",
    base: { repo: { full_name: "o/r" } },
    head: { repo: { full_name: "o/r" }, ref: "codex/42-x", sha: target.head },
  };
  const views = (reviews) => (args) => {
    const url = args.at(-1);
    return JSON.stringify(url.includes("reviews?") ? [reviews] : valid);
  };
  assert.equal(reviewReentryBlock({ repository: "o/r", issue: 42, target }, views([])), "");
  const reviews = [{ body: `<!-- dod-guard:review-pr head=${"c".repeat(40)} recommendation=APPROVE -->` }];
  assert.match(
    reviewReentryBlock({ repository: "o/r", issue: 42, target }, views(reviews)),
    /already has its formal review/u,
  );
  const moved = { ...target, head: "b".repeat(40) };
  assert.match(
    reviewReentryBlock({ repository: "o/r", issue: 42, target: moved }, views([])),
    /moved off the parked head/u,
  );
});
