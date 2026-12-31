// review-pr steps 6 and 7 as pbi-step's last review node: post the review
// once, label each inline comment with its GH-<id>, and fold the whole review
// into one stage result.
import { readFileSync } from "node:fs";
import { at, findings, readJson, readStage } from "./review-io.mjs";
import { labelComments, reviewComments } from "./review-post-comments.mjs";
import { postWholeFileComments, requirePostedCoverage } from "./review-post-files.mjs";
import { postReview } from "./review-post-github.mjs";
import { oneLine, STAGES, stoppedAt } from "./review-steps.mjs";

const RELEASE =
  "Correct the failed review step and rerun review-pr at the verified head before merging.";

function result(outcome, summary, blocked = "") {
  return JSON.stringify({ outcome, blocked, unblocks_when: blocked ? RELEASE : "", summary });
}

function isCurrentReview(context, posted) {
  return posted.reviewHead === context.head;
}

function requiresCoverage(context, posted) {
  const payload = readJson(at(context.dir, "payload.json"));
  return isCurrentReview(context, posted) && String(payload.body).includes("dod-guard:review-pr all-findings=");
}

function finishReview(context, posted) {
  const { dir, repository, pr, head } = context;
  if (isCurrentReview(context, posted)) postWholeFileComments(context);
  const reviewHead = posted.reviewHead ?? head;
  labelComments({ ...context, reviewId: posted.reviewId, head: reviewHead });
  const comments = reviewComments(dir, repository, pr);
  if (requiresCoverage(context, posted)) requirePostedCoverage(context, comments);
  return findings([
    "report", "--review-id=" + posted.reviewId, "--head=" + reviewHead, "--comments=" + comments,
  ]);
}

// The review stage's one result for pbi-step's step join. `prep` names the
// file that holds prep's output, which the review node writes to the run's
// folder: a long output outgrows a Windows command line (32,767 characters).
export function post({ prep, repository, pr }) {
  if (!prep) {
    throw new Error("missing --prep");
  }
  // A prep node that never ran substitutes as empty text, so its file is empty.
  const prepOut = readFileSync(prep, "utf8");
  const prepped =
    prepOut.trim() === "" ? { state: "blocked", blocked: "review-pr's prep never ran" } : JSON.parse(prepOut);
  if (prepped.state === "exists") {
    return result("advanced", prepped.summary);
  }
  if (prepped.state !== "ready") {
    return result("blocked", "review-pr stopped at prep", oneLine(prepped.blocked ?? "prep did not finish"));
  }
  const { dir, head } = prepped;
  const states = Object.fromEntries(STAGES.map((name) => [name, readStage(dir, name)]));
  const stopped = stoppedAt(states);
  if (stopped) {
    return result("blocked", `review-pr stopped at ${stopped.name}`, oneLine(stopped.blocked));
  }
  let posted;
  try {
    posted = postReview({ dir, repository, pr, head });
  } catch (error) {
    // ASSUMPTION: a readback that itself fails leaves the post's fate unknown,
    // so the summary says the post failed rather than that nothing was posted.
    return result("blocked", "review-pr's post failed", oneLine(error.message));
  }
  const stands = `review ${posted.url} stands`;
  let reported;
  try {
    reported = finishReview({ dir, repository, pr, head }, posted);
  } catch (error) {
    return result("blocked", stands, stands + "; " + oneLine(error.message));
  }
  const ids = reported.map((finding) => `${finding.id} ${finding.severity} ${finding.file}:${finding.line}`);
  const recommendation = posted.recommendation ?? states.build.recommendation;
  return result(
    "advanced",
    [`${recommendation} ${posted.url}`, ...ids].join("; "),
  );
}
