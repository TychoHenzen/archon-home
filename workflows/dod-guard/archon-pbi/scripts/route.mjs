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

import { ownersOf } from "./route-stages.mjs";
import { queueOf } from "./route-queue.mjs";
import { stop } from "./route-text.mjs";
import { stepRoot } from "./route-step.mjs";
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
