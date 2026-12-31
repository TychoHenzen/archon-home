// assess.md's rules applied to what was read from GitHub: which stage runs next
// on an In Progress root. decide() is pure, so the tests drive it offline.

import { pullRules } from "./assess-pulls.mjs";
import { followReroute } from "./assess-reroute.mjs";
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
