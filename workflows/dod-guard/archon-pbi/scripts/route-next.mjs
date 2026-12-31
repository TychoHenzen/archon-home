// The root a queue takes next, or why it takes none: the order of its roots
// and the roots in flight that hold the build queue's Todo roots back.

import { ownersOf } from "./route-stages.mjs";
import { unfinishedTodo, queueOf } from "./route-queue.mjs";
import { whyOf, park } from "./route-text.mjs";

// The order a queue takes its roots in, before Project order. The build
// queue resumes In Progress work first, the furthest along ahead of the rest,
// as dod-guard's classifier ranks them (selectGroup in queue-classifier.mjs),
// and a Todo root with an unfinished branch beside In Progress work with no
// pull request. Of the Todo roots it starts the owner's before the ones
// pbi-discovery-queue filed (queue.mjs `discovered`), whatever their Project
// order (owner, 2026-12-04): discovery filed issues faster than the build
// delivered them, and they went ahead of the owner's own work. The refine
// queue refines first what a root in flight waits for, since that root can
// move no further until it is built, then mends a Todo root's body, then
// refines new Backlog. `waited` says whether a root in flight waits for the
// group (waitedFor).
const RANK = {
  refine: (group, waited) => {
    if (waited(group)) {
      return 0;
    }
    return group.kind === "needs-refinement" ? 1 : 2;
  },
  build: (group) => {
    if (group.status === "In Progress") {
      return group.openPullRequest ? 0 : 1;
    }
    if (unfinishedTodo(group)) {
      return 1;
    }
    return group.discovered ? 3 : 2;
  },
  merge: () => 0,
};

export const readyOf = (readiness, group) => readiness.get(group.rootIssueNumber)?.ready === true;

// The roots in flight, in Project order: each waits with its own pushed
// delivery branch and no pull request (queue.mjs classify `inFlight`).
export const inFlightRoots = (groups) => groups.filter((group) => group.inFlight).sort((a, b) => a.order - b.order);

// Whether a root in flight waits for any issue of the group, as a blocker,
// the issue its park waits on, or what those wait for in turn (queue.mjs
// awaitedBy). A group built by hand without `members` is its root alone.
export function waitedFor(groups) {
  const awaited = new Set(inFlightRoots(groups).flatMap(({ awaits }) => awaits ?? []));
  return (group) => (group.members ?? [group.rootIssueNumber]).some((number) => awaited.has(number));
}

// Whether the roots in flight hold the build queue's Todo roots back. One
// root in flight that waits for the owner's answer, or that the workflow
// stopped trying after two stops, holds nothing back
// (queue.mjs classify `asking`): only a person ends that wait, and on
// 2026-12-09 and 2026-12-10 write-off's build queue stood idle for five and
// six hours behind one question while refined Todo roots waited (owner,
// 2026-12-11). The root started beside it is In Progress, which the queue
// resumes before any Todo root, and once it waits too there are two roots
// in flight and no third starts. So at most two branches are half built,
// not the four of 2026-12-01 to 2026-12-03. An explicit wait on another
// repository also allows one independent root when nothing in this queue can
// satisfy it: archon-home #294 waited for an upstream runtime fix and all four
// unrelated ready Todo roots stood idle. An in-repository blocker still gets
// its existing priority, and the original wait stays parked.
export function heldByFlight(groups) {
  const flights = inFlightRoots(groups);
  const canWaitBeside = (group) => group.asking === true ||
    (group.externalWait === true && (group.awaits ?? []).length === 0);
  return flights.length > 1 || flights.some((group) => !canWaitBeside(group));
}

// While roots in flight hold Todo roots back (heldByFlight), the build queue
// starts no Todo root, so new
// work never buries half-built work; In Progress roots still resume, and so
// does a Todo root held only by its own branch, which has no status of its
// own. A Todo root that a root in flight waits for still starts: otherwise
// neither could ever move. `gated` is true while mergeGate holds every Todo
// root back, the ones a root in flight waits for included: the merge queue
// never waits on the build queue, so the gate opens again once it merges.
// For the refine queue, `gated` is true while refineGate holds it back, and
// it then still refines what a root in flight waits for, and a Todo root with
// an owner's reply (reply.mjs `replied`): that root is refined already, leaves
// the build queue's Todo roots until refinement has read the reply, and so
// cannot make refinement outrun the build. Write-off showed
// why on 2026-12-05: eight refined Todo roots waited behind a root in flight,
// so the build queue would start none of them, the refine gate counted all
// eight and stayed shut, and the Backlog issue the root in flight waited for
// could never be refined. The merge queue starts no delivery, so neither
// hold applies to it.
export function startable(queue, groups, gated = false) {
  const waited = waitedFor(groups);
  if (queue === "refine") {
    return (group) => !gated || waited(group) || group.replied === true;
  }
  return queue === "build" ? buildStarts(waited, heldByFlight(groups), gated) : () => true;
}

const buildStarts = (waited, held, gated) => (group) =>
  group.status !== "Todo" || (!gated && (!held || waited(group)));

// Why the build queue's Todo roots wait: the first root in flight, its
// branch, and why that root itself waits, with any other root in flight named.
export function inFlightReason(groups) {
  const [first, ...rest] = inFlightRoots(groups);
  const root = `#${first.rootIssueNumber}`;
  const others = rest.length > 0 ? ` (${rest.map(({ rootIssueNumber }) => `#${rootIssueNumber}`).join(", ")} too)` : "";
  const why = first.reasons.join("; ") || `the classifier reads it as ${first.kind}`;
  return `Todo roots wait while ${root} is in flight on ${first.inFlight} with no pull request${others}. ${root} waits because ${why}`;
}

// What a queue that takes nothing says of the open sub-issues it leaves out:
// each one with its open pull request and the reasons its group is held
// (queue.mjs `leftOut`), so work that stands still never ends in silence.
// "" when no held group has one.
export function leftOutReason(groups) {
  const lines = groups.flatMap((group) =>
    (group.leftOut ?? []).map(({ issue, pulls }) => {
      const requests = pulls.map((number) => `#${number}`).join(", ");
      const why = group.reasons.join("; ") || `the classifier reads it as ${group.kind}`;
      const held = `the group of #${group.rootIssueNumber} is held: ${why}`;
      return `#${issue} (open pull request ${requests}) is left out because ${held}`;
    }),
  );
  return lines.join(". ");
}

// `withheld` says why the build queue held its Todo roots back, or is "".
function idleReason(queue, { groups, missingEvidence }, withheld) {
  if (groups.length === 0 && missingEvidence.length > 0) {
    return `held: the queue cannot be classified: ${missingEvidence.join("; ")}`;
  }
  const left = leftOutReason(groups);
  const reason = withheld || `no root waits for the ${queue} queue`;
  return left ? `${reason}. ${left}` : reason;
}

// Why the build queue held back the Todo roots in `mine`: a root in flight,
// the merge gate (`mergeWait`), or both, in that order. "" when neither did.
function withheldReason(mine, groups, mergeWait) {
  if (!mine.some((group) => group.status === "Todo")) {
    return "";
  }
  const inFlight = heldByFlight(groups) ? inFlightReason(groups) : "";
  return [inFlight, mergeWait].filter(Boolean).join(" ");
}

// Git checks a branch out in one worktree at a time, and a step switches to
// the root's delivery branch. A root whose branch another worktree holds
// belongs to the run there until its close lets the branch go.
export const holderOf = (held, group) =>
  [...held].find(([branch]) => branch.startsWith(`codex/${group.rootIssueNumber}-`));

// The first of `free` in the order this queue takes roots.
function bestOf(queue, free, groups) {
  const waited = waitedFor(groups);
  const rank = (group) => RANK[queue](group, waited);
  return [...free].sort((a, b) => rank(a) - rank(b) || a.order - b.order)[0];
}

// Why the queue takes none of `allowed` when every one of them has its branch
// checked out, or null when it has none to take.
function takenPick(allowed, held) {
  const taken = allowed.find((group) => holderOf(held, group));
  if (!taken) {
    return null;
  }
  const [branch, path] = holderOf(held, taken);
  const root = `#${taken.rootIssueNumber}`;
  const freed = "until the run there closes or that worktree is removed";
  const reason = `${root}'s branch ${branch} is checked out in ${path} ${freed}`;
  return { issue: null, reason };
}

// The first root in flight as the alert tells it (idle.mjs alertText): its
// issue, title, branch and newest park, and the other roots in flight.
function holdingOf(groups) {
  const [holder, ...others] = inFlightRoots(groups);
  return {
    issue: holder.rootIssueNumber,
    title: holder.title ?? "",
    branch: holder.inFlight,
    park: holder.park ?? null,
    others: others.map(({ rootIssueNumber }) => rootIssueNumber),
  };
}

// Why the queue takes no root. `waiting` counts the Todo roots the build queue
// held back behind a root in flight, so idle.mjs can tell such a tick from one
// with nothing to do. The merge gate alone sets none: it opens when the merge
// queue merges a root, which takes hours on an ordinary day.
function idlePick(queue, classified, { mine, wait, readiness }) {
  const { groups } = classified;
  const withheld = queue === "build" ? withheldReason(mine, groups, wait) : wait;
  const policy = [...readiness.values()]
    .filter(verdict => verdict.independentPolicy).map(verdict => verdict.reason);
  const reason = [idleReason(queue, classified, withheld), ...policy].join(". ");
  const idle = { issue: null, reason };
  const behind = queue === "build" && withheld !== "" && heldByFlight(groups);
  if (!behind) {
    return idle;
  }
  return { ...idle, waiting: mine.filter((group) => group.status === "Todo").length, holding: holdingOf(groups) };
}

// The root this queue takes next, or why it takes none. `queue` is the
// summarized classification (queue.mjs), `readiness` a Map from issue number
// to ready.mjs's verdict, and `held` a Map from each branch another worktree
// has checked out to that worktree's path. `wait` is the queue's gate reason
// when its gate is shut, and "" otherwise: mergeGate's for the build queue,
// which then holds its Todo roots back, and refineGate's for the refine
// queue, which then refines only what a root in flight waits for.
export function pickRoot(queue, classified, { readiness, held = new Map(), wait = "" }) {
  ownersOf(queue);
  const { groups } = classified;
  const mine = groups.filter((group) => {
    const verdict = readiness.get(group.rootIssueNumber);
    return queueOf(group, verdict?.ready === true, verdict?.independentPolicy) === queue;
  });
  const allowed = mine.filter(startable(queue, groups, wait !== ""));
  const free = allowed.filter((group) => !holderOf(held, group));
  const first = bestOf(queue, free, groups);
  if (first) {
    return { issue: first.rootIssueNumber, reason: readiness.get(first.rootIssueNumber)?.reason ?? whyOf(first) };
  }
  return takenPick(allowed, held) ?? idlePick(queue, classified, { mine, wait, readiness });
}
