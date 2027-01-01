import { existsSync, writeFileSync } from "node:fs";
import { at, findings, gh, readJson, writeJson } from "./review-io.mjs";
import { reviewComments } from "./review-post-comments.mjs";

// Numbered marker, not the path, is the idempotency key (two findings may share one file).
function findingMarker(body, head) {
  const match = String(body ?? "").match(/<!-- dod-guard:review-pr finding=\d+ head=[0-9a-f]{40} -->/u);
  if (!match || !match[0].includes("head=" + head + " ")) {
    throw new Error("Whole-file finding marker is missing or stale");
  }
  return match[0];
}

function postedFile(context, item, marker) {
  const { dir, repository, pr } = context;
  const comments = readJson(reviewComments(dir, repository, pr)).flat();
  const matches = comments.filter((comment) => !comment.in_reply_to_id && String(comment.body).includes(marker));
  if (matches.length > 1 || (matches.length === 1 && matches[0].path !== item.path)) {
    throw new Error("Duplicate or misplaced original whole-file finding " + marker);
  }
  return matches.length === 1;
}

function requirePayload(item, head) {
  if (item.commit_id !== head || item.subject_type !== "file") throw new Error("Stale whole-file finding payload");
}

function postOne(context, item) {
  const { dir, repository, pr, head } = context;
  requirePayload(item, head);
  const marker = findingMarker(item.body, head);
  if (postedFile(context, item, marker)) return;
  const input = at(dir, "whole-file-comment.json");
  writeJson(input, item);
  try {
    gh(["api", "--method", "POST", "repos/" + repository + "/pulls/" + pr + "/comments", "--input", input]);
  } catch (error) {
    if (!postedFile(context, item, marker)) throw error;
  }
}

export function postWholeFileComments(context) {
  const file = at(context.dir, "file-comments.json");
  if (!existsSync(file)) return;
  for (const item of readJson(file)) postOne(context, item);
}

// A complete readback proves each numbered root has its visible GH id.
export function requirePostedCoverage({ dir, repository, pr }, comments) {
  const reviews = at(dir, "reviews-after-post.json");
  const endpoint = "repos/" + repository + "/pulls/" + pr + "/reviews?per_page=100";
  writeFileSync(reviews, gh(["api", "--paginate", "--slurp", endpoint]));
  const coverage = findings(["coverage", "--reviews=" + reviews, "--comments=" + comments]);
  if (coverage.state !== "complete") throw new Error(coverage.reason ?? "Original finding coverage is not verified");
  return coverage;
}
