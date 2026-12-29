// Holding an issue for the next run without asking anyone: a HELD park the
// first time, a STUCK park once reask has released one before (ask.mjs
// words both). A stop on a timeout gets a HELD park each time, until its
// own retries run out (ask.mjs holdKind). The hold's whole reason goes beside it (advice.mjs).
// A STUCK park uses up those retries, so a root someone releases starts over.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { adviceBody, adviceOn, deleteComment, dropAdvice } from "./advice.mjs";
import { countsAsRetry, holdKind, clipped, heldPark, spentNote, stuckPark } from "./parks.mjs";
import { issueComments, markUsed, postComment } from "./answers.mjs";
import { REENTRY_DELAY, reviewPlanHold, reviewPlanReceipts } from "./review-plan-retry.mjs";
import { oneLine } from "./route.mjs";

const PARK = ["skills", "goal-sdlc", "scripts", "park.mjs"];
const { parkIssue } = await importDodGuard(...PARK);

const DEPS = {
  park: parkIssue,
  comments: issueComments,
  note: postComment,
  drop: deleteComment,
  spend: (repository, id) => markUsed(repository, id, spentNote),
};

// ASSUMPTION: a failed read of the issue's comments counts as no retry yet,
// so the worst case is one more retry, never a question.
function commentsOr(deps, repository, issue) {
  try {
    return deps.comments(repository, issue);
  } catch {
    return [];
  }
}

// Whether `held` shows `park` as the issue's one park. An issue parked
// before keeps that park, and its comments stay as they are.
const ownPark = (held, park) =>
  held.ok &&
  held.parked?.length === 1 &&
  held.parked[0].blocked === park.blocked;

function postAdvice(deps, { repository, issue }, whole) {
  try {
    deps.note(repository, issue, adviceBody(whole));
    return "";
  } catch (error) {
    const said = oneLine(error.message);
    return `the whole reason was not posted beside the hold: ${said}`;
  }
}

// The advice of earlier holds goes, since those holds are gone, and this
// hold's goes beside it unless `whole` is "". Returns what failed, or "".
function renewAdvice(deps, target, { comments, whole }) {
  const stale = adviceOn(comments).map(({ id }) => id);
  const stayed = dropAdvice(deps, target.repository, stale);
  return [
    stayed && `an earlier hold's whole reason stayed: ${stayed}`,
    whole && postAdvice(deps, target, whole),
  ]
    .filter(Boolean)
    .join("; ");
}

// A STUCK park uses up the retry notes that led to it (parks.mjs SPENT), so
// the root someone releases is held quietly once more before it is stuck
// again. A note that could not be marked still counts, and the root is then
// stuck at its first stop after the release, as every root was before.
// Returns what failed, or "".
function spendRetries(deps, repository, comments) {
  const failed = [];
  for (const { id } of comments.filter(({ body }) => countsAsRetry(body))) {
    try {
      deps.spend(repository, id);
    } catch (error) {
      failed.push(oneLine(error.message));
    }
  }
  return failed.length > 0 ? `a retry note still counts against it: ${failed.join("; ")}` : "";
}

function reviewPark(reason, comments, now, target) {
  return reviewPlanReceipts(comments).length
    ? stuckPark(reason)
    : reviewPlanHold(reason, now() + REENTRY_DELAY, target);
}

// Holds the issue, asking no one. When the hold comment cuts the reason
// short, the whole of it goes in a comment beside the hold. A failed write
// of that comment leaves the issue held, with the failure as the problem.
export function holdIssue({ repository, issue, reason, reviewPlan = false }, deps = DEPS) {
  const comments = reviewPlan ? deps.comments(repository, issue) : commentsOr(deps, repository, issue);
  const kind = holdKind(reason, comments);
  const park = reviewPlan
    ? reviewPark(reason, comments, deps.now ?? Date.now, reviewPlan)
    : kind.stuck ? stuckPark(reason, kind) : heldPark(reason);
  const { blocked, unblocks_when: unblocksWhen } = park;
  const at = { repository, issue, blocked, unblocksWhen };
  const held = deps.park({ action: "park", ...at });
  if (!ownPark(held, park)) {
    return held;
  }
  const whole = oneLine(reason, "the stop gave no reason");
  const kept = { comments, whole: clipped(whole) === whole ? "" : whole };
  const problem = [
    renewAdvice(deps, { repository, issue }, kept),
    !reviewPlan && kind.stuck && spendRetries(deps, repository, comments),
  ]
    .filter(Boolean)
    .join("; ");
  return problem ? { ...held, problem: `held, but ${problem}` } : held;
}
