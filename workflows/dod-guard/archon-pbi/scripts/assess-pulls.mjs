// assess.md's rules 2 to 7 on a root's open pull request. Pure, like
// assess-rules.mjs, which calls them.
import {
  checkpointAtHead,
  declaresOrdinary,
  failedChecks,
  ORDINARY_DECLARATION,
  partly,
  threadWithoutComment,
  unresolvedThreads,
} from "./assess-reading.mjs";
import { decided, short, undecided } from "./assess-verdicts.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { existingReview } = await importDodGuard("skills", "review-pr", "scripts", "lib", "posted-review.mjs");
const { reviewCoverage, verifyReviewCoverage } = await importDodGuard(
  "skills", "review-pr", "scripts", "lib", "review-coverage.mjs",
);

// Each rule of assess.md on an open pull request takes what was read and the
// path, and returns its decision, or null when the next rule decides.
function mergeRule(state) {
  const { pull } = state;
  if (pull.mergeable === "CONFLICTING") {
    return decided("conflict-triage", state, `#${pull.number} conflicts with its base`);
  }
  if (pull.mergeable !== "MERGEABLE") {
    return undecided(`GitHub reports #${pull.number}'s mergeability as ${pull.mergeable}`);
  }
  return null;
}

function checkpointRule(state) {
  const { facts, pull } = state;
  const converged = checkpointAtHead(facts, pull.headRefOid);
  if (typeof converged === "string") {
    return undecided(`#${facts.issue}'s handoff could not be read: ${converged}`);
  }
  if (!converged && pull.isDraft === false) {
    return undecided(`Ready PR #${pull.number} needs a checkpoint at ${short(pull.headRefOid)} before completion`);
  }
  const reason = `the handoff has no preflight checkpoint at ${short(pull.headRefOid)}`;
  return converged ? null : decided("submit-draft-pr", state, reason);
}

function declarationRule(state) {
  if (state.pull.isDraft === false && !declaresOrdinary(state.pull)) {
    const incomplete = wholeReadRule(state);
    if (incomplete) return incomplete;
    const reason = `Ready PR #${state.pull.number} needs ordinary convergence evidence before completion`;
    return reviewRule(state) ?? threadRule(state) ?? checkRule(state) ?? undecided(reason);
  }
  const reason = `#${state.pull.number}'s Convergence lacks "${ORDINARY_DECLARATION}"`;
  return declaresOrdinary(state.pull) ? null : decided("submit-draft-pr", state, reason);
}

const convergenceRule = (state) => (state.path === "structured" ? checkpointRule(state) : declarationRule(state));

function wholeReadRule({ facts, pull }) {
  const missing = partly(pull, facts.checks);
  return missing ? undecided(missing) : null;
}

function reviewRule(state) {
  const { pull } = state;
  const reviews = pull.reviews.nodes.map((review) => ({ id: review.databaseId, body: review.body }));
  const reason = `#${pull.number} converged at ${short(pull.headRefOid)} and has no review-pr review`;
  if (!existingReview(reviews).found) return decided("review-pr", state, reason);
  const contract = reviewCoverage(reviews);
  const comments = pull.reviewThreads.nodes.map((thread) => {
    const root = thread.comments.nodes[0];
    return { id: root?.databaseId, body: root?.body, pull_request_review_id: root?.pullRequestReview?.databaseId };
  });
  const coverage = verifyReviewCoverage(contract, comments);
  return coverage.state === "blocked" ? undecided(coverage.reason) : null;
}

function threadRule(state) {
  const { pull } = state;
  const threads = unresolvedThreads(pull);
  if (threads === null) {
    return undecided(threadWithoutComment(pull));
  }
  if (threads.length === 0) {
    return null;
  }
  const findings = threads.join(" ");
  const reason = `#${pull.number} is reviewed and has unresolved threads: ${findings}`;
  return decided("fix-pr-review", { ...state, findings }, reason);
}

function checkRule(state) {
  const { facts, pull } = state;
  const failed = failedChecks(facts.checks);
  if (failed.length === 0) {
    return null;
  }
  return decided("repair-check", state, `required checks failed at ${short(pull.headRefOid)}: ${failed.join(", ")}`);
}

// Rules 2 to 7 of assess.md, in order.
const PULL_RULES = [mergeRule, convergenceRule, wholeReadRule, reviewRule, threadRule, checkRule];

// `state` holds what was read, the path, and the root's one branch and open pull request.
export function pullRules(state) {
  const { pull, branch } = state;
  if (pull === null) {
    return decided("submit-draft-pr", state, `${branch.name} has no open pull request`);
  }
  for (const rule of PULL_RULES) {
    const verdict = rule(state);
    if (verdict) {
      return verdict;
    }
  }
  return decided("complete-pr", state, `#${pull.number} is reviewed and has no unresolved review thread`);
}

