// What a queue does with the root it holds, one step at a time: which stage
// runs next, and when the root is finished or stops. These queue decisions
// need no model. No queue keeps a record of its own: every step re-reads
// GitHub, and the run's history (one entry per finished step) is its only
// memory.
//
// This module also re-exports the rest of routing, so callers import it from
// one place: route-stages.mjs names the stages, route-queue.mjs says which
// queue an issue waits in, route-next.mjs picks the root a queue takes,
// route-gates.mjs says when a queue has enough work, route-settle.mjs judges a
// stage's result, and route-text.mjs shapes what a queue hands back.

import { specBuild, stageName, ownersOf } from "./route-stages.mjs";
import { unfinishedTodo, queueOf } from "./route-queue.mjs";
import { whyOf, park, stop, oneLine } from "./route-text.mjs";
export { whyOf, oneLine, paragraphs } from "./route-text.mjs";
export {
  QUEUES,
  specBuild,
  stageName,
  openingStageName,
  ownersOf,
  misfit,
  builtSpec,
  secondReview,
} from "./route-stages.mjs";
export { unfinishedTodo, queueOf } from "./route-queue.mjs";
export {
  inFlightRoots,
  waitedFor,
  heldByFlight,
  startable,
  inFlightReason,
  holderOf,
  pickRoot,
} from "./route-next.mjs";
export { waitingRoots, refineGate, mergeGate, discoveryGate } from "./route-gates.mjs";
export { settle, capped } from "./route-settle.mjs";

function stepsOn(history, issue) {
  return history.filter((entry) => entry.issue === issue);
}

// refine-backlog-item refines a root in one pass. A root still waiting for
// refinement after a pass in this run would be refined forever.
function refineRoot(group, history) {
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

// next-ticket stops on a plan it cannot carry out: a missing step plan, or a
// plan defect (a plan that leaves out files its change touches, or a check
// that cannot run before the pull request exists). refine corrects only that
// part, whatever the root's Status. A second plan stop in one run means the
// correction did not hold, so the root parks.
const PLAN_STOPS = new Set(["step-plan-missing", "plan-defect"]);

const planStop = (last) =>
  last.outcome === "step-plan-missing" ? "a step plan is missing" : oneLine(last.blocked, "a plan is wrong");

function planRepair(queue, issue, history) {
  const mine = stepsOn(history, issue);
  const last = mine.at(-1);
  if (!PLAN_STOPS.has(last?.outcome)) {
    return null;
  }
  const what = planStop(last);
  if (mine.filter((entry) => PLAN_STOPS.has(entry.outcome)).length >= 2) {
    return park(
      issue,
      `Implementing #${issue} stopped on its plan again after refinement had already corrected it once in this run: ${what}`,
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

// A pushed handoff that names the branch tip but fails the post-push proof
// against the issue as it reads now (handoff.mjs): refinement changed the
// issue after implementation wrote it. The draft-PR stage would only refuse
// it, and only implementation rebuilds a handoff, so the root goes there with
// what the proof reported. A rebuild that still fails would repeat, so the
// root parks once implementation has advanced and the handoff is still stale.
const REMAINDER_SHOWN = 8;

function staleHandoff(issue, verdict, history) {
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
      `Implementation rebuilt the handoff for #${issue} in this run, and it still does not match the issue: ${reported}`,
      "Someone compares the issue's planned acceptance matrix with the newest implementation handoff comment, and fixes whichever is wrong.",
    );
  }
  return {
    action: "next-ticket",
    issue,
    reason: "the pushed handoff no longer matches the issue",
    note:
      `The pushed implementation handoff (handoff comment ${verdict.handoff} names the branch tip ${verdict.tip.slice(0, 8)}) ` +
      `no longer matches the issue as it reads now, so the draft-PR stage would refuse it. The post-push proof reports: ${reported}. ` +
      "Rebuild the handoff for this head from the issue's current planned acceptance matrix. It is stale, not live.",
  };
}

function leftReason(issue, at, group) {
  if (at === "done") {
    return `#${issue} is complete`;
  }
  if (at === "held") {
    return `#${issue} is held: ${group.reasons.join("; ")}`;
  }
  if (at === "none") {
    return `#${issue} has status ${group.status}, which no queue takes`;
  }
  return `#${issue} moved to the ${at} queue`;
}

// Whether the chosen stage starts without assess. Only refinement and a Todo
// root's implementation do; every other stage needs the pull request and branch
// that assess reads. A spec root in the build queue (the test-first or the
// plain build) has no pull request yet, and its build reads nothing assess
// would, so it starts directly too.
function startsDirect(owner, { status, build }, queue) {
  if (owner === "refine") {
    return true;
  }
  return owner === "next-ticket" && (status === "Todo" || (queue === "build" && specBuild(build)));
}

// The resolver's choice for a root a stage could not move (resolve.mjs). When
// it does not start directly, assess is told which stage the resolver chose.
function rerouted({ issue, group, queue }, { owner, note, reason }) {
  const direct = startsDirect(owner, group, queue);
  const action = direct ? owner : "assess";
  const choose = direct ? "" : ` The workflow chose ${stageName(owner)} (${owner}) for this step.`;
  const sent = `the workflow sent it back to ${stageName(owner)}: ${reason}`;
  // `chose` is the same choice for the scripted assess (assess.mjs), which
  // reads no note.
  return { action, issue, reason: sent, note: `${note}${choose}`, chose: direct ? "" : owner };
}

// A spec root's build, test first (tdd.mjs) or plain (plain.mjs), resumes from
// its own branch and ends at the draft pull request, so in the build queue it
// always runs next. It has no handoff by design, which assess would read as
// unimplemented.
function specStep(issue, group) {
  const how = group.build === "tdd" ? "a spec built test first" : "a spec built by the plain build";
  // A Todo root held only by its own branch has no decision status.
  const at = unfinishedTodo(group) ? "Todo, with its branch already pushed" : group.status;
  return { action: "next-ticket", issue, reason: `${at}, ${how}` };
}

// A root past refinement that no spec build starts: implementation for a Todo
// root, and otherwise assess, unless the pushed handoff is stale.
function startedStep(group, { issue, history, verdict, handoffOf }) {
  if (group.status === "Todo") {
    return { action: "next-ticket", issue, reason: "Todo" };
  }
  if (unfinishedTodo(group)) {
    return { action: "next-ticket", issue, reason: `Todo, with work already pushed: ${group.reasons.join("; ")}` };
  }
  const assess = { action: "assess", issue, reason: verdict?.reason ?? "In Progress" };
  return staleHandoff(issue, handoffOf(), history) ?? assess;
}

// The step on a root that stays in this queue.
function stepRoot(queue, group, look) {
  const { issue, history, reroute } = look;
  if (reroute) {
    return rerouted({ issue, group, queue }, reroute);
  }
  if (queue === "refine") {
    return refineRoot(group, history);
  }
  if (queue === "build" && specBuild(group.build)) {
    return specStep(issue, group);
  }
  return planRepair(queue, issue, history) ?? startedStep(group, look);
}

function notARoot(issue, missingEvidence) {
  const unread = missingEvidence.length > 0 ? `: ${missingEvidence.join("; ")}` : "";
  return stop(issue, `#${issue} is not a root in the queue${unread}`, "missing");
}

// One step of a queue on the root it holds. The step runs while the root
// stays in this queue; once it moves on, is held (a park is a hold) or is
// complete, the run stops and the queue that owns it now picks it up.
// `reroute` is the resolver's pending choice for the root, or null; it wins
// over the checks that would park the root again for the same stop.
// `handoffOf` reads the root's handoff verdict (handoff.mjs readHandoff); it
// is called only where assess would otherwise run, so no other route reads
// GitHub for it.
export function routeRoot(queue, { groups, missingEvidence }, look) {
  ownersOf(queue);
  const { issue, readiness, history, reroute = null, handoffOf = () => null } = look;
  const group = groups.find((candidate) => candidate.rootIssueNumber === issue);
  if (!group) {
    return notARoot(issue, missingEvidence);
  }
  const verdict = readiness.get(issue);
  const at = queueOf(group, verdict?.ready === true, verdict?.independentPolicy);
  if (at === "held" && verdict?.independentPolicy) return stop(issue, verdict.reason, at);
  return at === queue
    ? stepRoot(queue, group, { issue, history, reroute, handoffOf, verdict })
    : stop(issue, leftReason(issue, at, group), at);
}
