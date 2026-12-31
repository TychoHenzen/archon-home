import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { clipped, retryNote, RETRIED, TIMED_OUT, SPENT, STUCK } from "./parks.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");
const { trustedRecords, recordPrefix } = await importDodGuard("lib", "comment-record.mjs");

export const REENTRY_DELAY = 15 * 60_000;
const PREFIX = STUCK + "The workflow will retry review planning after ";
const RECEIPT = { heading: "## Review planning retry", marker: "<!-- pbi-review-plan-reentry -->" };

// Only a deterministic planner rejection can request this additional attempt.
export function retryableReviewPlan(step) {
  return step?.owner === "review-pr" && !step.question &&
    /^the plan was refused \d+ times: (?:The review plan's scanner lists are refused;|Plan slot ")/u.test(step.blocked);
}

export const reviewPlanReceipts = (comments) => trustedRecords(comments, RECEIPT);

export function reviewPlanHold(reason, due, target) {
  return {
    blocked: `${PREFIX}${due} #${target.number} at ${target.head}: ${clipped(reason)}`,
    unblocks_when:
      "The queue retries review planning once after a short cooldown. " +
      "No required check or review is skipped.",
  };
}

export function reviewPlanReentry(park, comments) {
  if (!park.blocked.startsWith(PREFIX)) return null;
  const match = /^(\d+) #(\d+) at ([0-9a-f]{40}): (.+)$/u.exec(park.blocked.slice(PREFIX.length));
  if (!match) return { act: "keep" };
  const receipts = reviewPlanReceipts(comments);
  const own = receipts.find(({ body }) => body.includes(`<!-- park:${park.commentId} -->`));
  if (receipts.length && !own) return { act: "keep" };
  return {
    act: "retry-review",
    due: Number(match[1]),
    target: { number: Number(match[2]), head: match[3] },
    reason: match[4],
    noted: Boolean(own),
  };
}

// Reserve the one extra attempt before deleting that exact park. If deletion
// fails, the same receipt permits finishing it, not posting another note.
export function releaseReviewPlan(step, repository, deps) {
  const ready = readyReviewPlan(step, repository, deps);
  if (ready.key) return ready;
  return finishReviewPlan({ step, repository, current: ready.current, deps });
}

function readyReviewPlan(step, repository, deps) {
  if (deps.now() < step.due) return { key: "later" };
  if (deps.reviewBlocked(repository, step.number)) return { key: "later" };
  const current = currentReviewPlan(step, repository, deps);
  if (current?.act !== "retry-review" || deps.now() < current.due) return { key: "later" };
  return { current };
}

function finishReviewPlan({ step, repository, current, deps }) {
  const problem = reentryProblem({ step, current, repository, deps });
  if (problem) return { key: "stuck", problem };
  if (!current.noted) noteReviewRetry(step, repository, deps);
  if (deps.reviewBlocked(repository, step.number)) return { key: "later" };
  const finalProblem = reentryProblem({ step, current, repository, deps });
  if (finalProblem) return { key: "stuck", problem: finalProblem };
  return dropConfirmedReviewPlan({ step, repository, current, deps });
}

function currentReviewPlan(step, repository, deps) {
  const comments = deps.comments(repository, step.number);
  const park = parkedRecords(comments).at(-1);
  return park?.commentId === step.parkId ? reviewPlanReentry(park, comments) : null;
}

function reentryProblem({ step, current, repository, deps }) {
  return deps.reviewReentryBlock({
    repository,
    issue: step.number,
    target: current.target,
  });
}

function noteReviewRetry(step, repository, deps) {
  const spentReason = retryNote(step.reason)
    .replaceAll(RETRIED, SPENT)
    .replaceAll(TIMED_OUT, SPENT);
  const body =
    `${recordPrefix(RECEIPT)}\n\n<!-- park:${step.parkId} -->\n\n${spentReason}`;
  deps.note(repository, step.number, body);
}

function dropConfirmedReviewPlan({ step, repository, current, deps }) {
  if (!currentReviewPlan(step, repository, deps)?.noted) {
    return { key: "later", problem: "the exact park or its retry receipt was not confirmed" };
  }
  deps.drop(repository, step.parkId);
  return { key: "retried" };
}
