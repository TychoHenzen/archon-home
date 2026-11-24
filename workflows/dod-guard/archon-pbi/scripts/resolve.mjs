// What happens to a root after a stage stopped on it without asking the owner
// anything. A strong session (the resolve node) reads why it stopped and
// either sends the root back to one of the queue's stages with a written
// direction, or writes the question the owner is asked. Nothing here trusts
// that session: its choice is checked against the queue and against how
// often this run already sent the root back.
//
// A reroute waits in the run's reroutes.json until the next route follows it.
// It is never part of history.json, which records only finished steps.

import { ownerQuestion } from "./ask.mjs";
import { oneLine, ownersOf, stageName } from "./route.mjs";

// Two tries per root per run. A third would mean the resolver's own reading
// is wrong, and only the owner can tell how.
export const REROUTES = 2;

export const REROUTE_FILE = "reroutes.json";

// The resolve node's answer, copied by keep-resolve only when the node
// finished: Archon never lets a node read a failed node's output, so act
// reads this file instead. Settle deletes it at the start of every step, so
// it never holds an earlier step's answer.
export const RESOLVED_FILE = "resolved.json";

// The reroute the resolver chose for this root that no route has followed yet.
export function pendingReroute(reroutes, issue) {
  return reroutes.findLast((entry) => entry.issue === issue && !entry.followed) ?? null;
}

// The resolve node's output when it ran and finished, or null. A node that
// failed or was cut off leaves no usable answer, and the owner is asked.
export function resolvedOf(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && typeof value.act === "string" ? value : null;
  } catch {
    return null;
  }
}

function refusal({ queue, issue, resolved, tried }) {
  if (resolved.act !== "reroute") {
    return `the resolver answered "${resolved.act}", which is neither reroute nor ask`;
  }
  if (!ownersOf(queue).includes(resolved.owner)) {
    return `the resolver chose ${stageName(resolved.owner)}, which the ${queue} queue does not run`;
  }
  if (!oneLine(resolved.note)) {
    return `the resolver chose ${stageName(resolved.owner)} but gave it no direction`;
  }
  if (tried.length >= REROUTES) {
    return `the workflow already sent #${issue} back ${tried.length} times in this run`;
  }
  return "";
}

// The owner hears what the workflow already tried, so the answer does not
// suggest the same thing again.
function withTries(question, tried) {
  if (tried.length === 0) {
    return question;
  }
  const tries = tried.map((entry, index) => `(${index + 1}) ${entry.reason}`).join(" ");
  return `${question} The workflow already tried to fix this itself in this run, and it did not hold: ${tries}`;
}

// `decision` is settle's park ({blocked, unblocks_when, ask}), where `ask` is
// the question settle chose for the owner when the resolver gives none;
// `resolved` is the resolve node's answer or null. Returns {reroute} to keep
// for the next route, or {ask} with the question for the owner. `problem`
// says why a reroute the resolver chose was refused, for the run's log.
export function resolution({ queue, issue, decision, resolved, reroutes }) {
  const tried = reroutes.filter((entry) => entry.issue === issue);
  const fallback = oneLine(decision.ask, ownerQuestion(decision));
  if (resolved === null) {
    return { ask: withTries(fallback, tried), problem: "the resolver gave no usable answer, so the owner is asked" };
  }
  const question = oneLine(resolved.question, fallback);
  if (resolved.act === "ask") {
    return { ask: withTries(question, tried), problem: "" };
  }
  const refused = refusal({ queue, issue, resolved, tried });
  if (refused) {
    return { ask: withTries(question, tried), problem: refused };
  }
  const reroute = {
    issue,
    owner: resolved.owner,
    note: oneLine(resolved.note),
    reason: oneLine(resolved.reason, `it chose ${stageName(resolved.owner)}`),
    followed: false,
  };
  return { reroute, problem: "" };
}
