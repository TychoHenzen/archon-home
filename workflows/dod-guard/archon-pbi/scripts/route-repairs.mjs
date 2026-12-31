// Recoverable refinement, plan, and handoff stops; a repeated failed repair parks the root.
import { ownersOf } from "./route-stages.mjs";
import { whyOf, park, oneLine } from "./route-text.mjs";

function stepsOn(history, issue) {
  return history.filter((entry) => entry.issue === issue);
}

// refine-backlog-item refines a root in one pass. A root still waiting for
// refinement after a pass in this run would be refined forever.
export function refineRoot(group, history) {
  const issue = group.rootIssueNumber;
  const why = whyOf(group);
  const refined = stepsOn(history, issue).some((entry) => entry.owner === "refine" && entry.outcome === "advanced");
  if (!refined) {
    return { action: "refine", issue, reason: why };
  }
  return park(
    issue,
    `Refinement already ran on #${issue} in this run, but the issue still does not pass the refinement check: ${why}.`,
    "Someone fixes the issue so it passes refinement.",
  );
}

// Re-plan only missing/defective plans; a second stop means the correction did not hold.
const PLAN_STOPS = new Set(["step-plan-missing", "plan-defect"]);

const planStop = (last) =>
  last.outcome === "step-plan-missing" ? "a step plan is missing" : oneLine(last.blocked, "a plan is wrong");

export function planRepair(queue, issue, history) {
  const mine = stepsOn(history, issue);
  const last = mine.at(-1);
  if (!PLAN_STOPS.has(last?.outcome)) {
    return null;
  }
  const what = planStop(last);
  if (mine.filter((entry) => PLAN_STOPS.has(entry.outcome)).length >= 2) {
    return park(
      issue,
      `Implementing #${issue} stopped on its plan again after refinement had already corrected it once ` +
      `in this run: ${what}`,
      "Someone corrects the plan on the issue.",
    );
  }
  if (!ownersOf(queue).includes("refine")) {
    return park(
      issue,
      `#${issue}'s plan needs correcting, and the ${queue} queue cannot re-plan an issue: ${what}`,
      "Someone corrects the plan on the issue.",
    );
  }
  const reason =
    last.outcome === "step-plan-missing"
      ? "next-ticket stopped with step-plan-missing; write only the missing step plans"
      : `next-ticket stopped with plan-defect; correct only what this names: ${last.blocked}`;
  return { action: "refine", issue, reason };
}

// Only implementation can rebuild a stale handoff after refinement. Park if a rebuild still fails.
const REMAINDER_SHOWN = 8;

export function staleHandoff(issue, verdict, history) {
  if (verdict?.stale !== true) {
    return null;
  }
  const shown = verdict.remainder.slice(0, REMAINDER_SHOWN).map((line) => oneLine(line));
  const more = verdict.remainder.length - shown.length;
  const reported = `${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
  const last = stepsOn(history, issue).at(-1);
  if (last?.owner === "next-ticket" && last.outcome === "advanced") {
    return park(
      issue,
      `Implementation rebuilt the handoff for #${issue} in this run, ` +
      `and it still does not match the issue: ${reported}`,
      "Someone compares the issue's planned acceptance matrix with the newest implementation handoff comment, " +
      "and fixes whichever is wrong.",
    );
  }
  return {
    action: "next-ticket",
    issue,
    reason: "the pushed handoff no longer matches the issue",
    note:
      `The pushed implementation handoff (handoff comment ${verdict.handoff} ` +
      `names the branch tip ${verdict.tip.slice(0, 8)}) ` +
      "no longer matches the issue as it reads now, so the draft-PR stage would refuse it. " +
      `The post-push proof reports: ${reported}. ` +
      "Rebuild the handoff for this head from the issue's current planned acceptance matrix. It is stale, not live.",
  };
}
