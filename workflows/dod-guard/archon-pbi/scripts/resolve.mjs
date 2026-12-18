// What happens to a root after a stage stopped on it without asking the owner
// anything. A strong session (the resolve node) reads why it stopped and
// either sends the root back to one of the queue's stages with a written
// direction, holds it until another issue closes, moves it to the owner's
// repository its fix belongs in, holds it quietly for the next run, or, only
// for a permission, a secret, money or an action the workflow may not take,
// writes the question the owner is asked. Nothing here trusts that session:
// its choice is checked against the queue, against how often this run
// already sent the root back, and against GitHub for the issue a wait names
// and the repository a move files in. Any answer that does not stand is a
// quiet hold, never a question.
//
// A reroute waits in the run's reroutes.json until a step that read it has
// settled (pbi-route.mjs markFollowed), so a step cut off first gets it again.
// It is never part of history.json, which records only finished steps.

import { moveTarget } from "./move.mjs";
import { oneLine, ownersOf, paragraphs, stageName } from "./route.mjs";

// Two tries per root per run. A third would mean the resolver's own reading
// is wrong, so the root is held for the next run, which starts fresh.
export const REROUTES = 2;

// The stages a stop is never sent back from in the same run. A review-pr
// review is one pass by the owner's rule: sending a stopped review back runs
// a second whole review, over an hour, while the queue waits on one pull
// request. The root is held instead, so the run ends, and reask releases the
// hold once for a later run.
const ONE_PASS = Object.freeze(["review-pr"]);

// How many more times this run may send `issue` back after `owner`, the
// stage that stopped on it. The resolver is told this number, so with none
// left it holds or waits instead of choosing a reroute the code would refuse.
export function reroutesLeft(reroutes, issue, owner) {
  if (ONE_PASS.includes(owner)) {
    return 0;
  }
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
// failed or was cut off leaves no usable answer, and the root is held.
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

function refusal({ queue, issue, resolved, tried, stopped }) {
  if (resolved.act !== "reroute") {
    return `the resolver answered "${resolved.act}", which is not reroute, wait, move, hold or ask`;
  }
  if (ONE_PASS.includes(stopped)) {
    return `${stageName(stopped)} runs once per pull request, so the workflow does not send #${issue} back after it stopped`;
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

// Why the root is held when the resolver gave no reason that stands: the
// stage's own words. The hold comment cuts them short (ask.mjs heldPark).
export function holdReason(decision) {
  const owner = decision.step?.owner;
  const where = owner ? stageName(owner) : "a stage";
  const report = oneLine(decision.blocked);
  return report ? `${where} stopped: ${report}` : `${where} stopped and gave no reason`;
}

// The wait on `on`. Its reason says what the root waits for, and the
// resolver's note, when it has one, is the follow-up for the first step
// after the hold (follow-up.mjs).
function waitOn(on, resolved) {
  const followUp = oneLine(resolved.note);
  const reason = oneLine(resolved.reason, `it waits for ${on}`);
  return { wait: { on, reason, ...(followUp && { followUp }) }, problem: "" };
}

// A wait that cannot stand, say because its issue closed while the resolver
// ran, holds the root quietly. The hold's reason keeps the follow-up, which
// the next run's retry note quotes whole (advice.mjs).
function keepFollowUp(held, resolved) {
  const followUp = oneLine(resolved.note);
  const reason = `${held.hold.reason} The resolver's follow-up: ${followUp}`;
  return followUp ? { ...held, hold: { reason } } : held;
}

// `decision` is settle's output for the stop ({issue, step, blocked,
// unblocks_when, question}); `resolved` is the resolve node's answer or null.
// Returns {reroute} to keep for the next route, {wait} with the issue to hold
// the root for and any follow-up, {move} with the repository to file it in,
// {hold} with the reason to hold it quietly for the next run, or {ask} with
// the question for the owner. Only the resolver's own `ask` with a question
// asks: an answer the code cannot use is a hold. `problem` says why the
// resolver's answer was not used, for the run's log. `isOpen(ref)` is read
// only for a wait, and says whether that issue is still open;
// `takesIssues(to)` is read only for a move.
export function resolution({ queue, repository, issue, decision, resolved, reroutes, isOpen, takesIssues }) {
  const tried = reroutes.filter((entry) => entry.issue === issue);
  const hold = (problem) => ({ hold: { reason: holdReason(decision) }, problem });
  if (resolved === null) {
    return hold("the resolver gave no usable answer, so the root is held for the next run");
  }
  if (resolved.act === "ask") {
    const question = paragraphs(resolved.question);
    return question ? { ask: question, problem: "" } : hold("the resolver chose to ask the owner but wrote no question");
  }
  if (resolved.act === "hold") {
    return { hold: { reason: oneLine(resolved.reason) || holdReason(decision) }, problem: "" };
  }
  // A wait is no reroute, so a root this run may not send back can still wait.
  if (resolved.act === "wait") {
    const { on, problem } = waitOf({ repository, issue, resolved, isOpen });
    return on ? waitOn(on, resolved) : keepFollowUp(hold(problem), resolved);
  }
  // A move is no reroute either. The owner settled every move in advance, so
  // it is never put to them as a question.
  if (resolved.act === "move") {
    const { to, problem } = moveOf({ repository, resolved, takesIssues });
    return to
      ? { move: { to, reason: oneLine(resolved.reason, `its fix belongs in ${to}`) }, problem: "" }
      : hold(problem);
  }
  const refused = refusal({ queue, issue, resolved, tried, stopped: decision.step?.owner });
  if (refused) {
    return hold(refused);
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
