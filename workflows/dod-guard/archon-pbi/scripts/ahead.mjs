// How far ahead of the build the refine queue works, read from the Project
// snapshot (queue.mjs snapshot). A spec written long before its build goes
// stale, and spec questions parked on the owner fill the refine queue's
// todo_limit. On 2026-12-05 six of those eight slots held write-off's
// milestones 4 to 7 while milestone 2 was still being built, and the root in
// flight then waited on an issue the refine queue could no longer reach.
//
// So an issue that waits for other issues is refined only once each of them
// is next to build (`nextToBuild`): the refine queue stays one step ahead of
// the build, never more. queue.mjs classify lets the refine queue take a held
// Backlog root once all it waits for is next to build, and the gate after
// refine-spec (questions.mjs specGate) leaves a spec that refine-spec linked
// behind anything else where it is, without asking the owner. Both read this
// one module, so the queue never takes a root that the gate would only leave
// waiting again.
//
// `waitsOn` is everything a root in flight waits for, through blockers,
// sub-issues and split replacements, so the build and refine queues can
// still start that work while the in-flight hold keeps every other root back
// (route-next.mjs startable).
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { indexSnapshot } = await importDodGuard("lib", "closure-index.mjs");
const { rootsNaming, supersedesRecords } = await importDodGuard("lib", "supersedes-record.mjs");

const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
const closedState = (state) => String(state ?? "").toLowerCase() === "closed";

// Whether an issue's Project Status says refinement is done with it.
// ASSUMPTION: the refine queue moves a spec out of Backlog only once it is
// refined, so any other Status counts as refined, and an issue with no
// Status (not on the Project) counts as not refined.
const refinedStatus = (status) => typeof status === "string" && status !== "" && status !== "Backlog";

// The snapshot's issues, and which of them are open.
// ASSUMPTION: the snapshot's own copy of an issue is newer than a reference's
// state.
function issueBook(taken) {
  const { repository } = taken;
  const issues = new Map((taken.issues ?? []).map((found) => [found.number, found]));
  const here = (ref) => same(ref?.repository, repository);
  // A blocker reference from a `blockedBy` list, or an issue number of this repository.
  const refOf = (ref) => (typeof ref === "number" ? { repository, number: ref } : ref);
  const closed = (ref) => {
    const found = here(ref) ? issues.get(ref.number) : undefined;
    return closedState(found ? found.state : ref?.state);
  };
  const open = (number) => issues.has(number) && !closed({ repository, number });
  return { issues, here, refOf, closed, open };
}

// Each issue's Project Status, by number.
function statuses(taken, { here }) {
  return new Map(
    (taken.items ?? [])
      .filter((item) => here(item.content ?? item))
      .map((item) => [item.content?.number, item.fields?.find(({ name }) => name === "Status")?.value ?? null]),
  );
}

// What carries each issue's work, and what still holds it.
function board(taken) {
  const book = issueBook(taken);
  const { issues, here, closed, open } = book;
  const empty = { items: [], issues: [], pullRequests: [], branches: [] };
  const { roots } = supersedesRecords(indexSnapshot({ ...empty, ...taken }));
  // Its open sub-issues and the open issues whose supersedes record names it (a split epic's new issues).
  const allParts = (number) => [
    ...(issues.get(number)?.children ?? []).filter(here).map((child) => child.number),
    ...rootsNaming(roots, number),
  ];
  const parts = (number) => allParts(number).filter(open);
  const split = (ref) => here(ref) && issues.has(ref.number) && allParts(ref.number).length > 0;
  // Closed, or a parent or split epic whose parts are all closed, which has
  // delivered its work and only waits for the closure walk to close it.
  const delivered = (ref) => closed(ref) || (split(ref) && parts(ref.number).length === 0);
  const openBlockers = (number) => (issues.get(number)?.blockedBy ?? []).filter((ref) => !delivered(ref));
  return { ...book, status: statuses(taken, book), parts, delivered, openBlockers };
}

// Every number reached from `starts` through `after`, the starts included.
function reach(starts, after) {
  const reached = new Set();
  const pending = [...starts];
  while (pending.length > 0) {
    const number = pending.pop();
    if (!reached.has(number)) {
      reached.add(number);
      pending.push(...after(number));
    }
  }
  return reached;
}

// The issue and every open issue that carries its work, through any depth.
const familyOf = ({ parts }, number) => reach([number], parts);

// Whether every member of a family that does the work itself is refined, and
// nothing outside the family holds any of them.
function familyReady(issueBoard, members) {
  const { parts, delivered, refOf, here, status, openBlockers } = issueBoard;
  const working = [...members].filter((member) => parts(member).length === 0 && !delivered(refOf(member)));
  const refined = working.every((member) => refinedStatus(status.get(member)));
  const inside = (blocker) => here(blocker) && members.has(blocker.number);
  return refined && [...members].every((member) => openBlockers(member).every(inside));
}

// Whether the build queue could take the issue's work next: it is closed, or
// its family is ready. A blocker in another repository, or one the snapshot
// does not hold, is not.
// ASSUMPTION: the owner asked that refinement wait until each blocker is
// "closed or already refined", so that it stays one milestone ahead. A
// blocker refined but itself still waiting for another open issue does not
// count: write-off's milestone 4 would otherwise be refined as soon as
// milestone 3 was, milestone 5 after it, and so on to the last.
function isNextToBuild(issueBoard, reference) {
  const ref = issueBoard.refOf(reference);
  if (issueBoard.delivered(ref)) {
    return true;
  }
  if (!issueBoard.here(ref) || !issueBoard.issues.has(ref.number)) {
    return false;
  }
  return familyReady(issueBoard, familyOf(issueBoard, ref.number));
}

// Every open issue of this repository that `numbers` wait for, themselves
// included: their blockers, and the issues that carry each one's work, to
// any depth. An issue the snapshot does not hold is kept but not followed.
function waitsFor({ issues, open, here, parts, openBlockers }, numbers) {
  const kept = (number) => !issues.has(number) || open(number);
  const after = (number) =>
    [...parts(number), ...openBlockers(number).filter(here).map((ref) => ref.number)].filter(kept);
  return [...reach(numbers.filter(kept), after)].sort((a, b) => a - b);
}

// `taken` is the annotated snapshot: its repository, items and issues.
export function lineup(taken) {
  const issueBoard = board(taken);
  const { here, openBlockers } = issueBoard;
  const family = (number) => familyOf(issueBoard, number);
  const nextToBuild = (reference) => isNextToBuild(issueBoard, reference);
  const waitsOn = (numbers) => waitsFor(issueBoard, numbers);
  // The blockers in `refs` that are open and not next to build, as
  // `#<number>` for this repository and `owner/name#<number>` for another.
  // A reference's own state is GitHub's newest word on whether it is closed.
  const notNext = (refs) =>
    refs
      .filter((ref) => !closedState(ref?.state) && !nextToBuild(ref))
      .map((ref) => (here(ref) ? `#${ref.number}` : `${ref.repository}#${ref.number}`));

  return { family, nextToBuild, notNext, openBlockers, waitsOn };
}
