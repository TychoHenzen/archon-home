import { writeFileSync } from "node:fs";
import { at, findings, gh, readJson } from "./review-io.mjs";

function validReviewRecord(record, found, repository, pr) {
  const prefix = `https://github.com/${repository}/pull/${pr}#pullrequestreview-`;
  const trustedAuthor = ["OWNER", "MEMBER", "COLLABORATOR"].includes(record?.author_association);
  const validUrl = found.url?.toLowerCase() === (prefix + found.reviewId).toLowerCase();
  const validCommit = record?.commit_id?.startsWith(found.headSha);
  return Number.isSafeInteger(found.reviewId) && validUrl && trustedAuthor && validCommit;
}

function readExistingReview(file, page, repository, pr) {
  writeFileSync(file, gh(["api", "--paginate", "--slurp", `${page}/reviews?per_page=100`]));
  const pages = readJson(file);
  if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) {
    throw new Error("could not verify the complete PR review list");
  }
  const records = pages.flat();
  const found = findings(["existing", `--reviews=${file}`]);
  const hasUnverifiedMarker = records.some(
    ({ body }) => body?.trimStart().startsWith("<!-- dod-guard:review-pr"),
  );
  if (!found.found && hasUnverifiedMarker) {
    throw new Error("formal review marker could not be verified");
  }
  const record = records.find(({ id }) => id === found.reviewId);
  if (found.found && !validReviewRecord(record, found, repository, pr)) {
    throw new Error("formal review record could not be verified");
  }
  return found;
}

function existingReviewResult(found) {
  return {
    reviewId: found.reviewId,
    url: found.url,
    recommendation: found.recommendation,
    reviewHead: found.headSha,
  };
}

function currentHead(page, expected) {
  const actual = JSON.parse(gh(["api", page])).head.sha;
  if (actual !== expected) {
    throw new Error(`the head moved from ${expected} to ${actual} during the review`);
  }
}

function attemptReviewPost({ page, dir, head, readback }) {
  try {
    const payload = at(dir, "payload.json");
    const posted = JSON.parse(gh(["api", "--method", "POST", `${page}/reviews`, "--input", payload]));
    return { result: { reviewId: posted.id, url: posted.html_url, reviewHead: head } };
  } catch (error) {
    const found = readback();
    return found.found ? { result: existingReviewResult(found) } : { error };
  }
}

function postNewReview({ page, dir, head, readback }) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const posted = attemptReviewPost({ page, dir, head, readback });
    if (posted.result) return posted.result;
    if (attempt === 2) throw posted.error;
  }
  throw new Error("unreachable");
}

export function postReview({ dir, repository, pr, head }) {
  const page = `repos/${repository}/pulls/${pr}`;
  const reviewsFile = at(dir, "reviews.json");
  const readback = () => readExistingReview(reviewsFile, page, repository, pr);
  const existing = readback();
  if (existing.found) return existingReviewResult(existing);
  currentHead(page, head);
  return postNewReview({ page, dir, head, readback });
}
