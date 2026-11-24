// review-pr steps 6 and 7 as pbi-step's last review node: post the review
// once, post the scanner comment parts, label each inline comment with its
// GH-<id>, and fold the whole review into one stage result.
import { writeFileSync } from "node:fs";
import { at, findings, gh, readJson, readStage, writeJson } from "./review-io.mjs";
import { oneLine, STAGES, stoppedAt } from "./review-steps.mjs";

function postFile(dir, name, body) {
  const file = at(dir, name);
  writeJson(file, body);
  return file;
}

// review-pr step 6: post once. After a failed or ambiguous post, step 2's
// readback decides: the review at this head is the posted one, no review means
// one more post, a review at another head stops.
function postReview(dir, repository, pr, head) {
  const page = `repos/${repository}/pulls/${pr}`;
  const readback = () => {
    writeFileSync(at(dir, "reviews.json"), gh(["api", "--paginate", "--slurp", `${page}/reviews?per_page=100`]));
    return findings(["existing", `--reviews=${at(dir, "reviews.json")}`]);
  };
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const posted = JSON.parse(gh(["api", "--method", "POST", `${page}/reviews`, "--input", at(dir, "payload.json")]));
      return { reviewId: posted.id, url: posted.html_url };
    } catch (error) {
      const found = readback();
      if (found.found && found.headSha === head) {
        return { reviewId: found.reviewId, url: found.url };
      }
      if (found.found || attempt === 2) {
        throw new Error(found.found ? `a review at ${found.headSha} appeared while posting` : error.message);
      }
    }
  }
  throw new Error("unreachable");
}

const flat = (text) => JSON.parse(text).flat();

// Each scanner part carries its head and part marker, so a part already listed
// is never posted twice.
function postScannerParts(dir, repository, pr) {
  const parts = readJson(at(dir, "scanner-comments.json"));
  if (parts.length === 0) {
    return;
  }
  const listed = () =>
    flat(gh(["api", "--paginate", "--slurp", `repos/${repository}/issues/${pr}/comments?per_page=100`]));
  const missing = () => {
    const bodies = listed().map((comment) => comment.body ?? "");
    return parts.filter((part) => !bodies.some((body) => body.includes(part.body.split("\n")[0])));
  };
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const left = missing();
    if (left.length === 0) {
      return;
    }
    for (const part of left) {
      try {
        gh([
          "api",
          "--method",
          "POST",
          `repos/${repository}/issues/${pr}/comments`,
          "--input",
          postFile(dir, "part.json", part),
        ]);
      } catch {
        break;
      }
    }
  }
  const still = missing();
  if (still.length > 0) {
    throw new Error(`scanner comment parts not posted: ${still.map((part) => parts.indexOf(part) + 1).join(", ")}`);
  }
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
  "Someone reviews the pull request by hand or reruns the review, then deletes this comment, and the queue picks the issue up again.";

function result(outcome, summary, blocked = "") {
  return JSON.stringify({ outcome, blocked, unblocks_when: blocked ? RELEASE : "", summary });
}

// The review stage's one result for pbi-step's step join.
export function post({ prep: prepOut = "", repository, pr }) {
  // A prep node that never ran substitutes as empty text.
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
    const current = JSON.parse(gh(["api", `repos/${repository}/pulls/${pr}`])).head.sha;
    if (current !== head) {
      throw new Error(`the head moved from ${head} to ${current} during the review`);
    }
    posted = postReview(dir, repository, pr, head);
  } catch (error) {
    // ASSUMPTION: a readback that itself fails leaves the post's fate unknown,
    // so the summary says the post failed rather than that nothing was posted.
    return result("blocked", "review-pr's post failed", oneLine(error.message));
  }
  const stands = `review ${posted.url} stands`;
  try {
    postScannerParts(dir, repository, pr);
    labelComments(dir, repository, pr, posted.reviewId);
  } catch (error) {
    return result("blocked", stands, `${stands}; ${oneLine(error.message)}`);
  }
  const comments = reviewComments(dir, repository, pr);
  const reported = findings(["report", `--review-id=${posted.reviewId}`, `--comments=${comments}`]);
  const ids = reported.map((finding) => `${finding.id} ${finding.severity} ${finding.file}:${finding.line}`);
  return result("advanced", [`${states.build.recommendation} ${posted.url}`, ...ids].join("; "));
}
