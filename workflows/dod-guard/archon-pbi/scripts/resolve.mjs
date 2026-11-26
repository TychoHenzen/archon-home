// What happens to a root after a stage stopped on it without asking the owner
// anything. A strong session (the resolve node) reads why it stopped and
// either sends the root back to one of the queue's stages with a written
// direction, holds it until another issue closes, moves it to the owner's
// repository its fix belongs in, or writes the question the owner is asked.
// Nothing here trusts that session: its choice is checked against the queue,
// against how often this run already sent the root back, and against GitHub
// for the issue a wait names and the repository a move files in.
//
// A reroute waits in the run's reroutes.json until the next route follows it.
// It is never part of history.json, which records only finished steps.

import { moveTarget } from "./move.mjs";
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

// An issue or pull request the resolver may wait for: `#N` in the root's own
// repository, or `owner/name#N` in another.
const ISSUE_REF = /^(?:([\w.-]+\/[\w.-]+))?#([1-9]\d*)$/u;

// `text` as a reference the workflow can follow, with the root's own
// repository shortened to `#N`, or "" when it names no single issue.
export function issueRef(text, repository) {
  const match = ISSUE_REF.exec(String(text ?? "").trim());
  if (!match) {
    return "";
  }
  const [, owner, number] = match;
  return owner && owner.toLowerCase() !== repository.toLowerCase() ? `${owner}#${number}` : `#${number}`;
}

// The issue a wait holds the root for, or why the wait cannot stand. A wait
// on an issue that is already closed would only come off at the next re-ask
// and stop the same way again. `isOpen` reads GitHub.
function waitOf({ repository, issue, resolved, isOpen }) {
  const on = issueRef(resolved.waits_on, repository);
  if (!on) {
    return { problem: `the resolver chose to wait but named no issue to wait for ("${oneLine(resolved.waits_on)}")` };
  }
  if (on === `#${issue}`) {
    return { problem: `the resolver chose to wait for #${issue}, the issue it stopped on` };
  }
  try {
    return isOpen(on) ? { on } : { problem: `the resolver chose to wait for ${on}, which is already closed` };
  } catch (error) {
    return { problem: `the workflow could not read whether ${on} is open: ${oneLine(error.message)}` };
  }
}

// The repository a move files the root in, or why the move cannot stand.
// `takesIssues(to)` reads GitHub.
function moveOf({ repository, resolved, takesIssues }) {
  const { to, problem } = moveTarget(repository, resolved.moves_to);
  if (!to) {
    return { problem };
  }
  try {
    return takesIssues(to) ? { to } : { problem: `the resolver chose to move the issue to ${to}, which takes no issues` };
  } catch (error) {
    return { problem: `the workflow could not read whether ${to} takes issues: ${oneLine(error.message)}` };
  }
}

function refusal({ queue, issue, resolved, tried }) {
  if (resolved.act !== "reroute") {
    return `the resolver answered "${resolved.act}", which is not reroute, wait, move or ask`;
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
export function clipped(text, limit = QUOTE_LIMIT) {
  if (text.length <= limit) {
    return text;
  }
  const cut = text.slice(0, limit);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : limit)} ... (the run's log has the rest)`;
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
// Returns {reroute} to keep for the next route, {wait} with the issue to hold
// the root for, {move} with the repository to file it in, or {ask} with the
// question for the owner. `problem` says why the resolver's answer was not
// used, for the run's log. `isOpen(ref)` is read only for a wait, and says
// whether that issue is still open; `takesIssues(to)` is read only for a move.
export function resolution({ queue, repository, issue, decision, resolved, reroutes, isOpen, takesIssues }) {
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
  // A wait is no reroute, so a root this run may not send back can still wait.
  if (resolved.act === "wait") {
    const { on, problem } = waitOf({ repository, issue, resolved, isOpen });
    return on
      ? { wait: { on, reason: oneLine(resolved.reason, `it waits for ${on}`) }, problem: "" }
      : { ask: question || fallback(), problem };
  }
  // A move is no reroute either. The owner settled every move in advance, so
  // it is never put to them as a question.
  if (resolved.act === "move") {
    const { to, problem } = moveOf({ repository, resolved, takesIssues });
    return to
      ? { move: { to, reason: oneLine(resolved.reason, `its fix belongs in ${to}`) }, problem: "" }
      : { ask: question || fallback(), problem };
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
