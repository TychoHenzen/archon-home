import { writeFileSync } from "node:fs";
import { at, findings, gh, readJson, writeJson } from "./review-io.mjs";

function postFile(dir, name, body) {
  const file = at(dir, name);
  writeJson(file, body);
  return file;
}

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

export function postReview(dir, repository, pr, head) {
  const page = `repos/${repository}/pulls/${pr}`;
  const file = at(dir, "reviews.json");
  const readback = () => readExistingReview(file, page, repository, pr);
  const existing = readback();
  if (existing.found) {
    return {
      reviewId: existing.reviewId,
      url: existing.url,
      recommendation: existing.recommendation,
      reviewHead: existing.headSha,
    };
  }
  const current = JSON.parse(gh(["api", page])).head.sha;
  if (current !== head) {
    throw new Error(`the head moved from ${head} to ${current} during the review`);
  }
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const payload = at(dir, "payload.json");
      const posted = JSON.parse(gh(["api", "--method", "POST", `${page}/reviews`, "--input", payload]));
      return { reviewId: posted.id, url: posted.html_url, reviewHead: head };
    } catch (error) {
      const found = readback();
      if (found.found) {
        return { reviewId: found.reviewId, url: found.url, recommendation: found.recommendation, reviewHead: found.headSha };
      }
      if (attempt === 2) {
        throw error;
      }
    }
  }
  throw new Error("unreachable");
}
