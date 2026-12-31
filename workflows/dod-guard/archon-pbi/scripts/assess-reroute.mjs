// Determine whether the explicitly chosen stage has its required target.
import { partly, threadWithoutComment, unresolvedThreads } from "./assess-reading.mjs";
import { decided, undecided } from "./assess-verdicts.mjs";

// The owners assess.md chooses among; a reroute naming any other goes to the session.
const OWNERS = new Set([
  "next-ticket",
  "conflict-triage",
  "submit-draft-pr",
  "review-pr",
  "fix-pr-review",
  "repair-check",
  "complete-pr",
]);

// The owners that work on an open pull request.
const NEEDS_PULL = new Set(["conflict-triage", "review-pr", "fix-pr-review", "repair-check", "complete-pr"]);

// What the chosen stage works on that is gone, or "".
function missingTarget({ chose, issue }, pull, branch) {
  if (NEEDS_PULL.has(chose) && pull === null) {
    return `the workflow chose ${chose}, but #${issue} has no open pull request`;
  }
  if (chose === "submit-draft-pr" && branch === null) {
    return `the workflow chose ${chose}, but #${issue} has no branch`;
  }
  return "";
}

// Why the chosen stage cannot be started on what was read, or "".
function rerouteProblem(facts, pull, branch) {
  if (!OWNERS.has(facts.chose)) {
    return `the workflow chose ${facts.chose}, which is not an In Progress stage`;
  }
  return missingTarget(facts, pull, branch);
}

const chosenFor = (chose) => `the workflow chose ${chose} for this step`;

// fix-pr-review also works on the threads, so the read must hold all of them.
function rerouteFindings({ chose, checks }, at) {
  const missing = partly(at.pull, checks);
  if (missing) {
    return undecided(missing);
  }
  const findings = unresolvedThreads(at.pull);
  if (findings === null) {
    return undecided(threadWithoutComment(at.pull));
  }
  return decided(chose, { ...at, findings: findings.join(" ") }, chosenFor(chose));
}

// The reroute's chosen stage wins over the rules ("Direction" in
// stage-rules.md); the read only fills in what that stage works on. A stage
// whose branch or pull request is gone goes to the session, which can say so.
// The direction note itself reaches the chosen stage's own session, so a note
// that narrows the findings still narrows them there.
export function followReroute(facts, pull, branch) {
  const problem = rerouteProblem(facts, pull, branch);
  if (problem) {
    return undecided(problem);
  }
  const at = { pull, branch };
  return facts.chose === "fix-pr-review"
    ? rerouteFindings(facts, at)
    : decided(facts.chose, at, chosenFor(facts.chose));
}
