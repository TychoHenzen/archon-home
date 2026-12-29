import { readFileSync, writeFileSync } from "node:fs";
import { at, findings, gh, readJson, readStage, writeJson } from "./review-io.mjs";
import { oneLine, STAGES, stoppedAt } from "./review-steps.mjs";

function postFile(dir, name, body) {
  const file = at(dir, name);
  writeJson(file, body);
  return file;
}

function reviewPages(dir, page) {
  const file = at(dir, "reviews.json");
  writeFileSync(file, gh(["api", "--paginate", "--slurp", `${page}/reviews?per_page=100`]));
  const pages = readJson(file);
  if (!Array.isArray(pages) || pages.length === 0 || !pages.every(Array.isArray)) {
    throw new Error("could not verify the complete PR review list");
  }
  return { file, records: pages.flat() };
}

function existingReview(dir, page, repository, pr) {
  const { file, records } = reviewPages(dir, page);
  const found = findings(["existing", `--reviews=${file}`]);
  if (!found.found) {
    if (records.some(({ body }) => body?.trimStart().startsWith("<!-- dod-guard:review-pr"))) {
      throw new Error("formal review marker could not be verified");
    }
    return null;
  }
  const record = records.find(({ id }) => id === found.reviewId);
  const url = `https://github.com/${repository}/pull/${pr}#pullrequestreview-${found.reviewId}`;
  const trusted = ["OWNER", "MEMBER", "COLLABORATOR"].includes(record?.author_association);
  if (!Number.isSafeInteger(found.reviewId) || found.url?.toLowerCase() !== url.toLowerCase() ||
      !trusted || !record?.commit_id?.startsWith(found.headSha)) {
    throw new Error("formal review record could not be verified");
  }
  return { reviewId: found.reviewId, url: found.url, recommendation: found.recommendation };
}

function postReview(dir, repository, pr, head) {
  const page = `repos/${repository}/pulls/${pr}`;
  const existing = existingReview(dir, page, repository, pr);
  if (existing) return existing;
  const current = JSON.parse(gh(["api", page])).head.sha;
  if (current !== head) throw new Error(`the head moved from ${head} to ${current} during the review`);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const posted = JSON.parse(gh(["api", "--method", "POST", `${page}/reviews`, "--input", at(dir, "payload.json")]));
      return { reviewId: posted.id, url: posted.html_url };
    } catch (error) {
      const found = existingReview(dir, page, repository, pr);
      if (found) return found;
      if (attempt === 2) {
        throw error;
      }
    }
  }
  throw new Error("unreachable");
}

function reviewComments(dir, repository, pr) {
  const file = at(dir, "comments.json");
  writeFileSync(file, gh(["api", "--paginate", "--slurp", `repos/${repository}/pulls/${pr}/comments?per_page=100`]));
  return file;
}

// `label` returns only inline comments still missing their GH-<id>.
function labelComments(dir, repository, pr, reviewId) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const comments = reviewComments(dir, repository, pr);
    findings(["label", `--review-id=${reviewId}`, `--comments=${comments}`, `--out=${at(dir, "edits.json")}`]);
    const edits = readJson(at(dir, "edits.json"));
    if (edits.length === 0) {
      return;
    }
    for (const edit of edits) {
      try {
        const file = postFile(dir, "edit.json", { body: edit.body });
        gh(["api", "--method", "PATCH", `repos/${repository}/pulls/comments/${edit.id}`, "--input", file]);
      } catch {
        break;
      }
    }
  }
  const comments = reviewComments(dir, repository, pr);
  findings(["label", `--review-id=${reviewId}`, `--comments=${comments}`, `--out=${at(dir, "edits.json")}`]);
  const left = readJson(at(dir, "edits.json"));
  if (left.length > 0) {
    throw new Error(`comments still lack their visible id: ${left.map((edit) => edit.id).join(", ")}`);
  }
}

const RELEASE =
  "Correct the failed review step and rerun review-pr at the verified head before merging.";

function result(outcome, summary, blocked = "") {
  return JSON.stringify({ outcome, blocked, unblocks_when: blocked ? RELEASE : "", summary });
}

// `prep` points to the run-folder file so long output stays out of the command line.
export function post({ prep, repository, pr }) {
  if (!prep) {
    throw new Error("missing --prep");
  }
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
    posted = postReview(dir, repository, pr, head);
  } catch (error) {
    // A failed readback leaves the POST result unknown.
    return result("blocked", "review-pr's post failed", oneLine(error.message));
  }
  const stands = `review ${posted.url} stands`;
  try {
    labelComments(dir, repository, pr, posted.reviewId);
  } catch (error) {
    return result("blocked", stands, `${stands}; ${oneLine(error.message)}`);
  }
  const comments = reviewComments(dir, repository, pr);
  const reported = findings(["report", `--review-id=${posted.reviewId}`, `--comments=${comments}`]);
  const ids = reported.map((finding) => `${finding.id} ${finding.severity} ${finding.file}:${finding.line}`);
  const summary = [`${posted.recommendation ?? states.build.recommendation} ${posted.url}`, ...ids].join("; ");
  return result("advanced", summary);
}
