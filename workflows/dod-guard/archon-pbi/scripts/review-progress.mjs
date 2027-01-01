import { assessGh, read, sleep } from "./assess-reads.mjs";
import { partly, unresolvedThreads } from "./assess-reading.mjs";
import { fewerReviewFindings } from "./review-progress-rules.mjs";

function readProgressFacts(input) {
  return read(input, assessGh(), sleep);
}

function samePull(pull, branch, last) {
  return pull.number === last.pull_request && pull.headRefOid === branch.sha;
}

function exactPull(facts, last) {
  if (facts.pulls.length !== 1 || facts.branches.length !== 1) return null;
  const [pull] = facts.pulls;
  if (!samePull(pull, facts.branches[0], last) || partly(pull, facts.checks)) {
    return null;
  }
  return pull;
}

// Yield to the next tick only for actual provider-read progress while keeping the original review.
export function reviewProgress(input, readFacts = readProgressFacts) {
  const { repository, number, last } = input;
  try {
    const facts = readFacts({ repository, issue: number, build: "plain", chose: "fix-pr-review" });
    const pull = exactPull(facts, last);
    if (!pull) return false;
    const open = unresolvedThreads(pull);
    return open !== null && fewerReviewFindings(last.finding_ids, open.join(" "));
  } catch {
    return false;
  }
}

function reviewCap(root, state, steps) {
  return root.queue === "merge" && !state.failed && steps.length >= root.max && state.fresh.action === "assess";
}

function advancedFix(last) {
  return last?.owner === "fix-pr-review" && last.outcome === "advanced" && last.finding_ids;
}

export function continuingReview(root, state, reviewProgressOf) {
  const { repository, past, number } = root;
  const steps = past.filter((step) => step.issue === number);
  const last = steps.at(-1);
  return reviewCap(root, state, steps) && advancedFix(last) && reviewProgressOf({ repository, number, last });
}
