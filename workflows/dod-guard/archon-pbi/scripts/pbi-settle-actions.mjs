import { run } from "./checkout.mjs";
import { reroutesOf } from "./pbi-route.mjs";
import { reroutesLeft } from "./resolve.mjs";
import { ownersOf, stageName } from "./route.mjs";
import { retryableReviewPlan } from "./review-plan-retry.mjs";

export function resolverStop({ decision, step, queue, dir, used, joined, repo }) {
  const { blocked, unblocks_when: unblocksWhen } = decision;
  const stage = `${step.owner} (${stageName(step.owner)})`;
  const left = String(reroutesLeft(reroutesOf(dir), step.issue, step.owner));
  const stop = {
    issue: step.issue,
    stage,
    note: step.note,
    owners: ownersOf(queue).join(", "),
    reroutes_left: left,
  };
  const reviewTarget = reviewTargetFor({ queue, step, joined, repo });
  return {
    decision: "resolve",
    reviewTarget,
    blocked,
    unblocks_when: unblocksWhen,
    summary: step.summary,
    question: step.question,
    ...stop,
    problem: used,
  };
}

function reviewTargetFor({ queue, step, joined, repo }) {
  if (queue !== "merge" || !retryableReviewPlan(step) || joined.pick?.pull_request <= 0) {
    return null;
  }
  return {
    number: joined.pick.pull_request,
    head: run("git", ["rev-parse", "HEAD"], repo).trim(),
  };
}

export { actCommand } from "./pbi-settle-act.mjs";
