// Holding an issue for the next run without asking anyone: a HELD park the
// first time, a STUCK park once reask has released one before (ask.mjs
// words both). A stop on a timeout gets a HELD park each time, until its
// own retries run out (ask.mjs holdKind). The hold's whole reason goes beside it (advice.mjs).
// A STUCK park uses up those retries, so a root someone releases starts over.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { deleteComment } from "./advice.mjs";
import { clipped, spentNote } from "./parks.mjs";
import { issueComments, markUsed, postComment } from "./answers.mjs";
import { oneLine } from "./route.mjs";
import {
  commentsOr,
  ordinaryPark,
  ownPark,
  renewAdvice,
  reviewPark,
  spendRetries,
} from "./hold-support.mjs";

const PARK = ["skills", "goal-sdlc", "scripts", "park.mjs"];
const { parkIssue } = await importDodGuard(...PARK);

const DEPS = {
  park: parkIssue,
  comments: issueComments,
  note: postComment,
  drop: deleteComment,
  spend: (repository, id) => markUsed(repository, id, spentNote),
};

// Holds the issue, asking no one. When the hold comment cuts the reason
// short, the whole of it goes in a comment beside the hold. A failed write
// of that comment leaves the issue held, with the failure as the problem.
export function holdIssue({ repository, issue, reason, reviewPlan = false }, deps = DEPS) {
  const comments = commentsForHold({ repository, issue, reviewPlan, deps });
  const { park, stuck } = parkForHold({ reason, comments, reviewPlan, deps });
  const { blocked, unblocks_when: unblocksWhen } = park;
  const at = { repository, issue, blocked, unblocksWhen };
  const held = deps.park({ action: "park", ...at });
  return finishHold({
    held,
    park,
    details: { repository, issue, reason, reviewPlan, comments, stuck },
    deps,
  });
}

function commentsForHold({ repository, issue, reviewPlan, deps }) {
  return reviewPlan
    ? deps.comments(repository, issue)
    : commentsOr(deps, repository, issue);
}

function parkForHold({ reason, comments, reviewPlan, deps }) {
  if (reviewPlan) {
    return {
      park: parkForReviewPlan({ reason, comments, target: reviewPlan, deps }),
      stuck: false,
    };
  }
  return ordinaryPark(reason, comments);
}

function finishHold({ held, park, details, deps }) {
  if (!ownPark(held, park)) return held;
  const problem = holdProblems(details, deps);
  return problem ? { ...held, problem: `held, but ${problem}` } : held;
}

function parkForReviewPlan({ reason, comments, target, deps }) {
  return reviewPark({ reason, comments, now: deps.now ?? Date.now, target });
}

function holdProblems({ repository, issue, reason, reviewPlan, comments, stuck }, deps) {
  const whole = oneLine(reason, "the stop gave no reason");
  const kept = { comments, whole: clipped(whole) === whole ? "" : whole };
  const advice = renewAdvice(deps, { repository, issue }, kept);
  const spent = !reviewPlan && stuck
    ? spendRetries(deps, repository, comments)
    : "";
  return [advice, spent].filter(Boolean).join("; ");
}
