// Which queue, if any, an open root waits in, read from its classifier group
// and its Project item.
//
// dod-guard's queue classifier sorts the roots, and each root's GitHub state
// alone decides its queue, so no two queues ever hold the same root:
// - refine: a Backlog root, or a Todo root whose body fails refinement or that
//   has a reply from the owner no refinement has read (reply.mjs).
// - build: a Todo root, an In Progress root with no pull request yet, or a
//   Todo root held only by its own unfinished delivery branch.
// - merge: an In Progress root whose draft pull request exists (ready.mjs
//   says when). From there the merge queue owns the one review, its fix and
//   the merge (owner, 2026-12-01).

// A Todo root held only by its own pushed delivery branch, which has no pull
// request: work that started and stopped, not new work. The classifier holds
// it (queue-readiness.mjs readyDecision), and no queue took it, so it held
// back every other Todo root as well. It reaches Todo with a branch when
// refinement corrects its plan and moves it to Todo (#480 on 2026-11-25),
// or when a person moves it. next-ticket adopts the branch and sets it In
// Progress again. queue.mjs classify sets `unfinishedTodo` only when nothing
// but that branch holds the root.
export function unfinishedTodo({ kind, unfinishedTodo: branchOnly }) {
  return kind === "hold" && branchOnly === true;
}

// A Backlog root held only by issues the build queue can take next is refined
// one step ahead of them (queue.mjs aheadOf).
const heldQueue = ({ ahead }) => (ahead ? "refine" : "held");

// The queue of a root that its group alone decides, or "" when its status does.
function groupQueue(group) {
  const { kind } = group;
  if (kind === "complete") {
    return "done";
  }
  // A follow-up changes no code, so no queue refines or builds it, whatever
  // its Project status or a reply on it. pbi-follow-up-queue runs its command
  // once the issue it follows has closed (result-follow-up.mjs).
  if (group.followUp) {
    return "follow-up";
  }
  if (unfinishedTodo(group)) {
    return "build";
  }
  if (kind === "hold") {
    return heldQueue(group);
  }
  return "";
}

function statusQueue(status, ready) {
  if (status === "Todo") {
    return "build";
  }
  if (status === "In Progress") {
    return ready ? "merge" : "build";
  }
  // ASSUMPTION: the classifier marks every other status eligible only by
  // mistake; no queue takes such a root, so it waits where a person sees it.
  return "none";
}

// A verified independent policy is held even when the ordinary status would refine.
function specialQueue({ kind, status }, independent) {
  if (status === "In Progress" && independent) return "held";
  return kind === "needs-refinement" || status === "Backlog" ? "refine" : "";
}

// `ready` is ready.mjs's verdict, read only for In Progress roots.
export function queueOf(group, ready = false, independent = false) {
  return groupQueue(group) || specialQueue(group, independent) || statusQueue(group.status, ready);
}
