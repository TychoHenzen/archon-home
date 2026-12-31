// Reclassify exact branch and blocker exceptions before choosing the queue.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ownBranch } from "./in-flight.mjs";

const { classifyQueue } = await importDodGuard("lib", "queue-classifier.mjs");

// Whether the root's own unfinished branch is all that holds it. The
// classifier stops at that branch and never reads the root's blockers or its
// refinement, so the root is classified again without the branch and read
// the way every other group is (`summarize`): it must then be eligible. The
// raw classifier faults every spec body for the plan records it never has,
// so only specGroup can find a spec root eligible. Write-off #65 was held on
// 2026-12-03 because this check read the raw classifier: its build stopped,
// refinement moved it back to Todo, and every Todo root waited behind it.
export function onlyItsBranch(taken, today, number, summarize) {
  const without = { ...taken, branches: taken.branches.filter((branch) => !ownBranch(number)(branch)) };
  const group = classifyQueue(without, { today }).groups.find(({ rootIssueNumber }) => rootIssueNumber === number);
  return group !== undefined && summarize(group).kind === "eligible";
}

// Why the refine queue may take a held Backlog root, or "" when it may not:
// every blocker that holds it is next to build (ahead.mjs nextToBuild), and
// once those blockers are set aside the root reads as one the refine queue
// takes. `freed` is the classification with those blockers set aside, the
// way onlyItsBranch sets a branch aside, so any other hold (a park, a
// supersedes record, a branch) still holds the root. A Todo root never
// reads `freed`: it is refined already, and its blockers decide its build.
export function aheadOf(group, members, line, freed, summarize) {
  if (group.kind !== "hold" || group.projectStatus !== "Backlog") {
    return "";
  }
  const unblocked = freed().get(group.rootIssueNumber);
  const kind = unblocked === undefined ? null : summarize(unblocked).kind;
  if (kind !== "eligible" && kind !== "needs-refinement") {
    return "";
  }
  const own = new Set(members);
  const waits = [
    ...new Set(
      members
        .flatMap((member) => line.openBlockers(member))
        .filter((blocker) => !own.has(blocker.number))
        .map(({ number }) => `#${number}`),
    ),
  ];
  if (waits.length === 0) {
    return "";
  }
  return (
    `#${group.rootIssueNumber} waits only for ${waits.join(", ")}, which the build queue can take next, ` +
    "so it is refined now, one step ahead of the build"
  );
}
