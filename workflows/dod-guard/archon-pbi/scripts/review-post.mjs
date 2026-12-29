// review-pr steps 6 and 7 as pbi-step's last review node: post the review
// once, label each inline comment with its GH-<id>, and fold the whole review
// into one stage result.
import { readFileSync, writeFileSync } from "node:fs";
import { at, findings, gh, readJson, readStage, writeJson } from "./review-io.mjs";
import { oneLine, STAGES, stoppedAt } from "./review-steps.mjs";

function postFile(dir, name, body) {
  const file = at(dir, name);
  writeJson(file, body);
  return file;
}

// review-pr step 6: post once. After a failed or ambiguous post, step 2's
// readback decides: the review at this head is the posted one, no review means
// one more post only when no review exists. A resumed node also checks before
// any POST; the first formal review stands after a later push or retarget.
function postReview(dir, repository, pr, head) {
  const page = `repos/${repository}/pulls/${pr}`;
  const readback = () => {
    const file = at(dir, "reviews.json");
    writeFileSync(file, gh(["api", "--paginate", "--slurp", `${page}/reviews?per_page=100`]));
    const pages = readJson(file);
    if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) {
      throw new Error("could not verify the complete PR review list");
    }
    const found = findings(["existing", `--reviews=${file}`]);
    const records = pages.flat();
    if (!found.found && records.some(({ body }) => body?.trimStart().startsWith("<!-- dod-guard:review-pr"))) {
      throw new Error("formal review marker could not be verified");
    }
    if (found.found) {
      const record = records.find(({ id }) => id === found.reviewId);
      const prefix = `https://github.com/${repository}/pull/${pr}#pullrequestreview-`;
      if (!Number.isSafeInteger(found.reviewId) || found.url?.toLowerCase() !== (prefix + found.reviewId).toLowerCase() ||
          !["OWNER", "MEMBER", "COLLABORATOR"].includes(record?.author_association) ||
          !record?.commit_id?.startsWith(found.headSha)) throw new Error("formal review record could not be verified");
    }
    return found;
  };
  const existing = readback();
  if (existing.found) return { reviewId: existing.reviewId, url: existing.url, recommendation: existing.recommendation };
  const current = JSON.parse(gh(["api", page])).head.sha;
  if (current !== head) throw new Error(`the head moved from ${head} to ${current} during the review`);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const posted = JSON.parse(gh(["api", "--method", "POST", `${page}/reviews`, "--input", at(dir, "payload.json")]));
      return { reviewId: posted.id, url: posted.html_url };
    } catch (error) {
      const found = readback();
      if (found.found) {
        return { reviewId: found.reviewId, url: found.url, recommendation: found.recommendation };
      }
      if (attempt === 2) {
        throw error;
      }
    }
  }
  throw new Error("unreachable");
}

function reviewComments(dir, repository, pr) {
  writeFileSync(
    at(dir, "comments.json"),
    gh(["api", "--paginate", "--slurp", `repos/${repository}/pulls/${pr}/comments?per_page=100`]),
  );
  return at(dir, "comments.json");
}

// Each inline comment ends with its own GH-<id>; `label` returns only the
// edits still missing, so a rerun after a failed PATCH repeats none.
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
    posted = postReview(dir, repository, pr, head);
  } catch (error) {
    // ASSUMPTION: a readback that itself fails leaves the post's fate unknown,
    // so the summary says the post failed rather than that nothing was posted.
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
  return result("advanced", [`${posted.recommendation ?? states.build.recommendation} ${posted.url}`, ...ids].join("; "));
}
