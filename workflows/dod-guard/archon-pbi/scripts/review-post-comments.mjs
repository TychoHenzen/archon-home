import { writeFileSync } from "node:fs";
import { at, findings, gh, readJson, writeJson } from "./review-io.mjs";

function readComments(dir, repository, pr) {
  const file = at(dir, "comments.json");
  writeFileSync(
    file,
    gh(["api", "--paginate", "--slurp", `repos/${repository}/pulls/${pr}/comments?per_page=100`]),
  );
  return file;
}

function pendingLabels(dir, repository, pr, reviewId) {
  const comments = readComments(dir, repository, pr);
  const edits = at(dir, "edits.json");
  findings(["label", `--review-id=${reviewId}`, `--comments=${comments}`, `--out=${edits}`]);
  return readJson(edits);
}

function writeLabel(dir, repository, pr, edit) {
  const file = at(dir, "edit.json");
  writeJson(file, { body: edit.body });
  gh(["api", "--method", "PATCH", `repos/${repository}/pulls/comments/${edit.id}`, "--input", file]);
}

export function labelComments(dir, repository, pr, reviewId) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const edits = pendingLabels(dir, repository, pr, reviewId);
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
  const left = pendingLabels(dir, repository, pr, reviewId);
  if (left.length > 0) {
    throw new Error(`comments still lack their visible id: ${left.map((edit) => edit.id).join(", ")}`);
  }
}

export function reviewComments(dir, repository, pr) {
  return readComments(dir, repository, pr);
}
