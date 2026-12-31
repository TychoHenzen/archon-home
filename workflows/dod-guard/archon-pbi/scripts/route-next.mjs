// The root a queue takes next, or why it takes none: the order of its roots
// and the roots in flight that hold the build queue's Todo roots back.

import { ownersOf } from "./route-stages.mjs";
import { unfinishedTodo, queueOf } from "./route-queue.mjs";
import { whyOf, park } from "./route-text.mjs";
import { waitedFor, startable } from "./route-flight.mjs";
import { idlePick } from "./route-idle-pick.mjs";
export { leftOutReason } from "./route-idle-pick.mjs";
export { inFlightRoots, waitedFor, heldByFlight, startable, inFlightReason } from "./route-flight.mjs";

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
