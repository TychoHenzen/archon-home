// Admit only the stage that belongs to the current queue and review state.
import { issueOf, readJson } from "./pbi-io.mjs";
import { builtSpec, misfit, ownersOf, secondReview, specBuild } from "./route.mjs";

function secondReviewOf(picked, { issue, reviewed }) {
  const again = picked.owner === "review-pr" && String(reviewed) === "true";
  return again ? secondReview(issueOf(issue), picked.pull_request) : null;
}

function builtSpecOf(picked, { issue, build }) {
  const built = picked.owner === "next-ticket" && specBuild(build) && picked.pull_request > 0;
  return built ? builtSpec(issueOf(issue), picked.pull_request) : null;
}

// Readiness placed this root in merge because an open PR exists. A fallback
// assess that loses that identity must not launch a new implementation.
function lostMergePull(picked, { queue, issue }) {
  if (queue !== "merge" || picked.owner !== "next-ticket" || picked.pull_request > 0) return null;
  return {
    blocked: `#${issue} entered merge with an open PR, but assess lost its identity: ${picked.reason}`,
    unblocks_when: "Re-read the actual open PR and its branch; do not start a duplicate implementation.",
  };
}

function misfitOf(picked, { queue, issue }) {
  const fits = picked.owner === "blocked" || ownersOf(queue).includes(picked.owner);
  return fits ? null : misfit(queue, issueOf(issue), picked);
}

// assess picks among every In Progress owner; the queue runs only its own.
// A pull request gets one review: `reviewed` is route's word that it has it,
// and then review-pr is refused in every queue, whatever assess read.
// `assess` names the file that holds assess's choice, not the choice: a long
// one outgrows a Windows command line (32,767 characters).
export function fitCommand({ queue, issue, assess, reviewed, build = "plan" }) {
  const picked = readJson(assess);
  const asked = { queue, issue, reviewed, build };
  const refusal = secondReviewOf(picked, asked) ?? builtSpecOf(picked, asked) ??
    lostMergePull(picked, asked) ?? misfitOf(picked, asked);
  return JSON.stringify(refusal ? { ...picked, owner: "blocked", ...refusal } : picked);
}
