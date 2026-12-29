import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { askGh } from "./answers.mjs";
import { clipped, retryNote, RETRIED, TIMED_OUT, SPENT, STUCK } from "./parks.mjs";

const { existingReview } = await importDodGuard("skills", "review-pr", "scripts", "lib", "posted-review.mjs");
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
    unblocks_when: "The queue retries review planning once after a short cooldown. No required check or review is skipped.",
  };
}

export function reviewPlanReentry(park, comments) {
  if (!park.blocked.startsWith(PREFIX)) return null;
  const match = /^(\d+) #(\d+) at ([0-9a-f]{40}): (.+)$/u.exec(park.blocked.slice(PREFIX.length));
  if (!match) return { act: "keep" };
  const receipts = reviewPlanReceipts(comments);
  const own = receipts.find(({ body }) => body.includes(`<!-- park:${park.commentId} -->`));
  if (receipts.length && !own) return { act: "keep" };
  return { act: "retry-review", due: Number(match[1]), target: { number: Number(match[2]), head: match[3] }, reason: match[4], noted: Boolean(own) };
}

// Reserve the one extra attempt before deleting that exact park. If deletion
// fails, the same receipt permits finishing it, not posting another note.
export function releaseReviewPlan(step, repository, deps) {
  if (deps.now() < step.due) return { key: "later" };
  if (deps.reviewBlocked(repository, step.number)) return { key: "later" };
  const read = () => {
    const comments = deps.comments(repository, step.number);
    const park = parkedRecords(comments).at(-1);
    return park?.commentId === step.parkId ? reviewPlanReentry(park, comments) : null;
  };
  const current = read();
  if (current?.act !== "retry-review" || deps.now() < current.due) return { key: "later" };
  const blocked = () => deps.reviewReentryBlock(repository, step.number, current.target);
  const problem = blocked();
  if (problem) return { key: "stuck", problem };
  if (!current.noted) {
    const body = `${recordPrefix(RECEIPT)}\n\n<!-- park:${step.parkId} -->\n\n${retryNote(step.reason).replaceAll(RETRIED, SPENT).replaceAll(TIMED_OUT, SPENT)}`;
    deps.note(repository, step.number, body);
  }
  if (deps.reviewBlocked(repository, step.number)) return { key: "later" };
  const finalProblem = blocked();
  if (finalProblem) return { key: "stuck", problem: finalProblem };
  if (!read()?.noted) return { key: "later", problem: "the exact park or its retry receipt was not confirmed" };
  deps.drop(repository, step.parkId);
  return { key: "retried" };
}

// Verify the same exact PR is still open, same-repository, at the parked
// head, and has no canonical formal review. Malformed reads fail closed.
export function reviewReentryBlock(repository, issue, target, gh = askGh()) {
  const root = `repos/${repository}/pulls/${target.number}`;
  const pull = JSON.parse(gh(["api", root]));
  if (pull.state !== "open" || pull.number !== target.number ||
      pull.head?.repo?.full_name !== repository || pull.base?.repo?.full_name !== repository ||
      !pull.head.ref.startsWith(`codex/${issue}-`)) return `PR #${target.number} is no longer the same open delivery PR; leaving its hold intact`;
  if (pull.head.sha !== target.head) return `PR #${target.number} moved off the parked head; leaving its hold intact`;
  const pages = JSON.parse(gh(["api", "--paginate", "--slurp", `${root}/reviews?per_page=100`]));
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error("could not read all formal reviews");
  return existingReview(pages.flat()).found
    ? `PR #${target.number} already has its formal review; keep the hold and address the original review` : "";
}
