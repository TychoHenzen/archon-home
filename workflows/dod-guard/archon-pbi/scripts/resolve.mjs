// What happens to a root after a stage stopped on it without asking the owner
// anything. A strong session (the resolve node) reads why it stopped and
// either sends the root back to one of the queue's stages with a written
// direction, or writes the question the owner is asked. Nothing here trusts
// that session: its choice is checked against the queue and against how
// often this run already sent the root back.
//
// A reroute waits in the run's reroutes.json until the next route follows it.
// It is never part of history.json, which records only finished steps.

import { oneLine, ownersOf, paragraphs, stageName } from "./route.mjs";

// Two tries per root per run. A third would mean the resolver's own reading
// is wrong, and only the owner can tell how.
export const REROUTES = 2;

// How many more times this run may send `issue` back. The resolver is told
// this number, so with none left it writes the owner's question itself
// instead of choosing a reroute the code would refuse.
export function reroutesLeft(reroutes, issue) {
  return Math.max(0, REROUTES - reroutes.filter((entry) => entry.issue === issue).length);
}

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

const times = (count) => (count === 1 ? "once" : `${count} times`);

// A stage's report can run to thousands of characters. The owner gets its
// opening, cut at a word, and the run's log keeps the whole of it.
export const QUOTE_LIMIT = 600;
function clipped(text) {
  if (text.length <= QUOTE_LIMIT) {
    return text;
  }
  const cut = text.slice(0, QUOTE_LIMIT);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : QUOTE_LIMIT)} ... (the run's log has the rest)`;
}

// What the owner is asked when no resolver question exists: the resolver
// failed, or the code refused its answer. Only the first and last paragraphs
// are the workflow's own voice. The stage wrote its report and its question
// for the resolver, so they follow under their own labels and are never
// presented as the workflow speaking. The earlier tries are only counted:
// their reasons were written for the run's log.
export function fallbackAsk(decision, tried) {
  const owner = decision.step?.owner;
  const where = owner ? ` at ${stageName(owner)}` : "";
  const again =
    tried.length > 0
      ? ` It already sent the issue back to a stage ${times(tried.length)} in this run, and the stop came back each time.`
      : "";
  const report = clipped(oneLine(decision.blocked));
  const unblock = clipped(oneLine(decision.unblocks_when));
  const asked = paragraphs(decision.question);
  return [
    `The workflow stopped on #${decision.issue}${where} and could not work out by itself how to go on.${again}`,
    report ? `What that stage reported, in its own words: ${report}` : "",
    unblock ? `What it said would let it go on: ${unblock}` : "",
    asked ? `It also asked:\n${asked}` : "",
    asked
      ? "Answer its question, or say how the workflow should go on instead."
      : "Reply with how the workflow should go on, or fix it on GitHub and reply that it is done.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// `decision` is settle's output for the stop ({issue, step, blocked,
// unblocks_when, question}); `resolved` is the resolve node's answer or null.
// Returns {reroute} to keep for the next route, or {ask} with the question
// for the owner. `problem` says why the resolver's answer was not used, for
// the run's log.
export function resolution({ queue, issue, decision, resolved, reroutes }) {
  const tried = reroutes.filter((entry) => entry.issue === issue);
  const fallback = () => fallbackAsk({ ...decision, issue }, tried);
  if (resolved === null) {
    return { ask: fallback(), problem: "the resolver gave no usable answer, so the owner is asked" };
  }
  const question = paragraphs(resolved.question);
  if (resolved.act === "ask") {
    return question
      ? { ask: question, problem: "" }
      : { ask: fallback(), problem: "the resolver chose to ask the owner but wrote no question" };
  }
  const refused = refusal({ queue, issue, resolved, tried });
  if (refused) {
    return { ask: question || fallback(), problem: refused };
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
