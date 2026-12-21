// Whether a queue has enough waiting work to be worth a run: the gates of the
// refine, merge and discovery queues.

import { queueOf } from "./route-queue.mjs";
import { readyOf } from "./route-next.mjs";

// The roots waiting for the refine and build queues to start them. `build`
// counts the Todo roots the build queue can take, one whose own branch
// already has work on it included, and `refine` the Backlog roots and failing
// Todo bodies the refine queue can take. In Progress work is under way, not
// waiting, so neither counts it. `todo` and `backlog` count every open root
// in that Project status, held ones too, so a reason can show the difference.
// ASSUMPTION: the queues take roots, so a sub-issue counts only as part of
// its root, never on its own.
export function waitingRoots({ groups }) {
  const takes = (queue) => groups.filter((group) => group.status !== "In Progress" && queueOf(group) === queue).length;
  // A follow-up is no root a queue takes (queueOf), so it is no Todo or Backlog root either.
  const inStatus = (status) => groups.filter((group) => group.kind !== "complete" && !group.followUp && group.projectStatus === status).length;
  const answering = groups.filter((group) => group.kind !== "complete" && group.awaitingAnswers === true).length;
  return { build: takes("build"), refine: takes("refine"), todo: inStatus("Todo"), backlog: inStatus("Backlog"), answering };
}

// A refined body pays off only once the build queue reaches its root, and one
// refined long before goes stale and is refined again: #491 was refined four
// times in November 2026 while Todo held 29 roots. So the refine queue takes
// no root, a failing Todo body included, while `limit` Todo roots or more are
// ready for the build queue. A held Todo root does not count: a gate on held
// roots could stay shut for good, with the mending that frees them behind it.
// A spec parked on the owner's questions is refined work waiting too, so it
// counts: without it, each refine run could put another round of questions
// to the owner however many already wait. While the gate is shut the queue
// still refines what a root in flight waits for (startable), since the
// Todo roots it counts may all be waiting behind that root.
// Returns why the queue waits, or "" when it may pick.
export function refineGate(classified, limit) {
  const { build, todo, answering } = waitingRoots(classified);
  if (build + answering < limit) {
    return "";
  }
  return (
    `Todo roots ready for the build queue: ${build} of ${todo} in Todo (${todo - build} held or failing refinement), ` +
    `and ${answering} waiting for the owner's answers to their spec questions, at or above todo_limit ${limit}; ` +
    `refinement waits until fewer are ready`
  );
}

// The merge queue takes one root at a time, and on CardCleaner it took one to
// six hours to review, fix and merge each, while the build queue opened a
// draft pull request about every hour. By 2026-12-05 18 drafts waited for the
// merge queue, the oldest two days old, each going stale as main moved under
// it. So the build queue starts no Todo root while `limit` roots or more wait
// for the merge queue. It still resumes In Progress work and a Todo root held
// only by its own branch, so a root it started always reaches its pull
// request. A held root waits for the owner or another issue rather than for
// the merge queue, so it does not count. `readiness` is pickRoot's.
// Returns why the build queue's Todo roots wait, or "" when they may start.
export function mergeGate(classified, readiness, limit) {
  const merging = classified.groups.filter((group) => queueOf(group, readyOf(readiness, group)) === "merge").length;
  if (merging < limit) {
    return "";
  }
  return (
    `Todo roots wait while ${merging} roots with an open pull request wait for the merge queue, ` +
    `at or above merge_limit ${limit}; the build queue starts new work once fewer do`
  );
}

// pbi-discovery-queue files what it decides into Backlog, where it waits for
// the refine queue and then the build queue. Undecided records wait safely in
// their comments, so the discovery queue decides none while `limit` roots or
// more already wait for those two queues. Held roots wait on the owner or a
// blocker rather than on a queue, so they do not count.
export function discoveryGate(classified, limit) {
  const { build, refine, todo, backlog } = waitingRoots(classified);
  const ready = build + refine;
  if (ready < limit) {
    return "";
  }
  return (
    `Roots waiting for the refine or build queue: ${ready} (${refine} for refinement, ${build} for build; ` +
    `held ones left out of ${backlog} in Backlog and ${todo} in Todo), at or above waiting_limit ${limit}; ` +
    `discoveries wait in their comments until fewer do`
  );
}
