import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { askGh } from "./answers.mjs";

const { existingReview } = await importDodGuard(
  "skills",
  "review-pr",
  "scripts",
  "lib",
  "posted-review.mjs",
);

export function reviewReentryBlock({ repository, issue, target }, gh = askGh()) {
  const root = `repos/${repository}/pulls/${target.number}`;
  const pull = JSON.parse(gh(["api", root]));
  if (!sameDeliveryPull(pull, { repository, issue, target })) {
    return `PR #${target.number} is no longer the same open delivery PR; leaving its hold intact`;
  }
  if (pull.head.sha !== target.head) {
    return `PR #${target.number} moved off the parked head; leaving its hold intact`;
  }
  const pages = readFormalReviewPages(gh, root);
  return existingReview(pages.flat()).found
    ? `PR #${target.number} already has its formal review; keep the hold and address the original review`
    : "";
}

function sameDeliveryPull(pull, { repository, issue, target }) {
  return pull.state === "open" &&
    pull.number === target.number &&
    pull.head?.repo?.full_name === repository &&
    pull.base?.repo?.full_name === repository &&
    pull.head.ref.startsWith(`codex/${issue}-`);
}

function readFormalReviewPages(gh, root) {
  const pages = JSON.parse(gh(["api", "--paginate", "--slurp", `${root}/reviews?per_page=100`]));
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error("could not read all formal reviews");
  }
  return pages;
}
