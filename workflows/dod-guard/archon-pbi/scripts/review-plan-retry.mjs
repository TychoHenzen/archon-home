import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { clipped, retryNote, STUCK } from "./parks.mjs";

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

export function reviewPlanHold(reason, due) {
  return {
    blocked: `${PREFIX}${due}: ${clipped(reason)}`,
    unblocks_when: "The queue retries review planning once after a short cooldown. No required check or review is skipped.",
  };
}

export function reviewPlanReentry(park, comments) {
  if (!park.blocked.startsWith(PREFIX)) return null;
  const match = /^(\d+): (.+)$/u.exec(park.blocked.slice(PREFIX.length));
  if (!match) return { act: "keep" };
  const receipts = reviewPlanReceipts(comments);
  const own = receipts.find(({ body }) => body.includes(`<!-- park:${park.commentId} -->`));
  if (receipts.length && !own) return { act: "keep" };
  return { act: "retry-review", due: Number(match[1]), reason: match[2], noted: Boolean(own) };
}

// Reserve the one extra attempt before deleting that exact park. If deletion
// fails, the same receipt permits finishing it, not posting another note.
export function releaseReviewPlan(step, repository, deps) {
  if (deps.now() < step.due) return { key: "later" };
  if (!step.noted) {
    const body = `${recordPrefix(RECEIPT)}\n\n<!-- park:${step.parkId} -->\n\n${retryNote(step.reason)}`;
    deps.note(repository, step.number, body);
  }
  deps.drop(repository, step.parkId);
  return { key: "retried" };
}
