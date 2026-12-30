// assess.md's rules applied to what was read from GitHub: which stage runs next
// on an In Progress root. decide() is pure, so the tests drive it offline.

import { pullRules } from "./assess-pulls.mjs";
import { partly, threadWithoutComment, unresolvedThreads } from "./assess-reading.mjs";
import { decided, short, undecided } from "./assess-verdicts.mjs";
import { specBuild } from "./route.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { classify } = await importDodGuard("skills", "next-ticket", "scripts", "resume-state-classify.mjs");
const { structuredMarkers } = await importDodGuard(
  "skills",
  "complete-pr",
  "scripts",
  "lib",
  "ordinary-evidence.mjs",
);

export { undecided };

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

// assess.md: a spec build (`tdd` or `plain`) is the ordinary path, since the
// route gives it only to a root with no structured record or comment; a
// `plan` build is the structured path when the issue carries a structured
// record, step plan or handoff. A plan build with none of them is a ticket
// from before the paths split: only a verified linked, converged ordinary
// pull request proves that its implementation already took the ordinary path.
function pathOf({ issue, build, body, comments, linkedOrdinary }) {
  if (specBuild(build)) {
    return "ordinary";
  }
  const markers = structuredMarkers({ issueNumber: issue, issue: { body }, comments });
  if (markers.length > 0) return "structured";
  return linkedOrdinary === true ? "ordinary" : null;
}

// Rule 1 on the structured path: the newest handoff by the login names the tip.
function handoffNamesTip({ comments, login }, tip) {
  return classify({ comments, login, tip, tipDate: "", ahead: 0 }).state === "live-handoff";
}

// What the read cannot settle, checked before any rule: the rules name one
// branch and one pull request at one head.
function unreadable(facts, pull) {
  const { issue, branches, pulls } = facts;
  if (branches.length > 1) {
    return `#${issue} has several codex/${issue}- branches: ${branches.map(({ name }) => name).join(", ")}`;
  }
  if (pulls.length > 1) {
    return `${branches[0].name} has several open pull requests: ${pulls.map(({ number }) => `#${number}`).join(", ")}`;
  }
  if (pull === null) {
    return "";
  }
  if (pull.headRefOid !== branches[0].sha) {
    return `#${pull.number}'s head ${short(pull.headRefOid)} is not the branch head ${short(branches[0].sha)}`;
  }
  return "";
}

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
function followReroute(facts, pull, branch) {
  const problem = rerouteProblem(facts, pull, branch);
  if (problem) {
    return undecided(problem);
  }
  const at = { pull, branch };
  return facts.chose === "fix-pr-review"
    ? rerouteFindings(facts, at)
    : decided(facts.chose, at, chosenFor(facts.chose));
}

function pathRules(facts, pull, branch) {
  const { issue } = facts;
  const path = pathOf(facts);
  if (path === null) {
    return undecided(`#${issue} takes the plan build but carries no step plan, handoff or structured record`);
  }
  if (path === "structured" && !handoffNamesTip(facts, branch.sha)) {
    const reason = `no pushed handoff names ${branch.name}'s head ${short(branch.sha)}`;
    return decided("next-ticket", { pull, branch }, reason);
  }
  return pullRules({ facts, path, pull, branch });
}

// assess.md's rules on what read() returned.
export function decide(facts) {
  const { issue, branches, pulls } = facts;
  const pull = pulls.length === 1 ? pulls[0] : null;
  const problem = unreadable(facts, pull);
  if (problem) {
    return undecided(problem);
  }
  const branch = branches[0] ?? null;
  if (facts.chose === "submit-draft-pr" && pull?.isDraft === false) {
    return undecided("A ready pull request cannot be sent back to draft submission");
  }
  if (facts.chose) {
    return followReroute(facts, pull, branch);
  }
  return branch === null
    ? decided("next-ticket", {}, `#${issue} has no codex/${issue}- branch`)
    : pathRules(facts, pull, branch);
}
