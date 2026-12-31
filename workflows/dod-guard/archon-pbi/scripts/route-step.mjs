// Select the next stage for a root that belongs to this queue.
import { specBuild, stageName } from "./route-stages.mjs";
import { unfinishedTodo } from "./route-queue.mjs";
import { planRepair, refineRoot, staleHandoff } from "./route-repairs.mjs";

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
export function stepRoot(queue, group, look) {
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
