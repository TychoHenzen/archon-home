import { existsSync, writeFileSync } from "node:fs";
import { at, findings, gh, readJson, writeJson } from "./review-io.mjs";

function readComments(dir, repository, pr) {
  const file = at(dir, "comments.json");
  writeFileSync(
    file,
    gh(["api", "--paginate", "--slurp", `repos/${repository}/pulls/${pr}/comments?per_page=100`]),
  );
  return file;
}

function pendingLabels(dir, repository, pr, reviewId, head) {
  const comments = readComments(dir, repository, pr);
  const edits = at(dir, "edits.json");
  findings(["label", `--review-id=${reviewId}`, `--comments=${comments}`, `--out=${edits}`, `--head=${head}`]);
  return readJson(edits);
}

function writeLabel(dir, repository, pr, edit) {
  const file = at(dir, "edit.json");
  writeJson(file, { body: edit.body });
  gh(["api", "--method", "PATCH", `repos/${repository}/pulls/comments/${edit.id}`, "--input", file]);
}

export function labelComments(dir, repository, pr, reviewId, head) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const edits = pendingLabels(dir, repository, pr, reviewId, head);
    if (edits.length === 0) {
      return;
    }
    for (const edit of edits) {
      try {
        writeLabel(dir, repository, pr, edit);
      } catch {
        break;
      }
    }
  }
  const left = pendingLabels(dir, repository, pr, reviewId, head);
  if (left.length > 0) {
    throw new Error(`comments still lack their visible id: ${left.map((edit) => edit.id).join(", ")}`);
  }
}

export function reviewComments(dir, repository, pr) {
  return readComments(dir, repository, pr);
}

// Whole-file comments are separate from the formal COMMENT review. Their
// numbered marker, not the path, is the idempotency key (two findings may
// share one file). Never invent a review comment from an unverified payload.
function findingMarker(body, head) {
  const match = String(body ?? "").match(/<!-- dod-guard:review-pr finding=\d+ head=[0-9a-f]{40} -->/u);
  if (!match || !match[0].includes(`head=${head} `)) throw new Error("Whole-file finding marker is missing or stale");
  return match[0];
}

function postedFile(dir, repository, pr, item, marker) {
  const comments = readJson(readComments(dir, repository, pr)).flat();
  const matches = comments.filter((comment) => !comment.in_reply_to_id && String(comment.body).includes(marker));
  if (matches.length > 1 || (matches.length === 1 && matches[0].path !== item.path)) {
    throw new Error(`Duplicate or misplaced original whole-file finding ${marker}`);
  }
  return matches.length === 1;
}

export function postWholeFileComments(dir, repository, pr, head) {
  const file = at(dir, "file-comments.json");
  if (!existsSync(file)) return;
  for (const item of readJson(file)) {
    if (item.commit_id !== head || item.subject_type !== "file") throw new Error("Stale whole-file finding payload");
    const marker = findingMarker(item.body, head);
    if (postedFile(dir, repository, pr, item, marker)) continue;
    const input = at(dir, "whole-file-comment.json");
    writeJson(input, item);
    try {
      gh(["api", "--method", "POST", `repos/${repository}/pulls/${pr}/comments`, "--input", input]);
    } catch (error) {
      if (!postedFile(dir, repository, pr, item, marker)) throw error;
    }
  }
}

// A fresh complete readback proves every original numbered root comment has
// a visible GH id. A partial response stops here, and complete-pr also gates
// the same durable contract if a later tick encounters the existing review.
export function requirePostedCoverage(dir, repository, pr, comments) {
  const reviews = at(dir, "reviews-after-post.json");
  writeFileSync(reviews, gh(["api", "--paginate", "--slurp", `repos/${repository}/pulls/${pr}/reviews?per_page=100`]));
  const coverage = findings(["coverage", `--reviews=${reviews}`, `--comments=${comments}`]);
  if (coverage.state !== "complete") throw new Error(coverage.reason ?? "Original finding coverage is not verified");
  return coverage;
}
