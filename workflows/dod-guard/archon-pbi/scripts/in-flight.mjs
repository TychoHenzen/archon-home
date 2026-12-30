// What the classifier's groups say about a root in flight (a root whose own
// delivery branch is pushed with no pull request while the root waits): the
// branch, whether only a person ends its wait, what the queue alert tells the
// owner about it, and the issues it waits for. queue.mjs classify reads these.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { awaitedOf } from "./parks.mjs";
import { planOfPark } from "./reask.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

export const ownBranch = (number) => ({ name }) => String(name).startsWith(`codex/${number}-`);

// The classifier kinds of a root that a pushed branch can keep in flight.
const FLIGHT_KINDS = new Set(["hold", "needs-refinement"]);

// The root's own delivery branch when the root is work in flight: the branch
// is pushed with no pull request, and the root waits, held or sent back to
// refinement for any reason, a park on the owner's question included. The
// classifier marks only a Todo or Backlog root held by its branch
// (`unfinishedBranch`): its parked decision comes first and says nothing of
// the branch, so a root parked in the middle of its build held no new work
// back. On 2026-12-01 to 2026-12-03 that left write-off #64, #66, #67 and #68
// half built on four branches, as the build queue started each next Todo root.
// ASSUMPTION: the snapshot lists each branch's name and pull request, not its
// commits, so a pushed branch counts as one with commits, as dod-guard's
// branchReasons counts it.
// A closed root is never in flight: no queue takes a closed issue, so nothing
// would ever end its hold. On 2026-12-06 dod-guard #1317 and #1318 were
// closed by hand once #1379 had delivered them, their own branches stayed
// pushed, and the build queue started none of nine ready Todo roots for 15
// hours. `closed` is whether the root issue is closed.
export function inFlightBranch({ rootIssueNumber, kind }, branches, closed) {
  if (closed || !FLIGHT_KINDS.has(kind)) {
    return "";
  }
  const own = branches.find((branch) => ownBranch(rootIssueNumber)(branch) && branch.openPullRequest !== true);
  return own ? String(own.name) : "";
}

// Whether only a person ends the root's wait: its newest park is a question
// for the owner, asked through Archon or on the issue itself, or the hold
// the workflow leaves after the root stopped twice, which stays until
// someone deletes it (reask.mjs planOfPark "ask" and "keep"). No run of any
// queue ends such a wait, so the build queue starts one more Todo root
// beside it (route-next.mjs heldByFlight). A stuck hold counted as an ordinary
// root in flight until 2026-12-13: write-off #142 stopped twice on
// timeouts on 2026-12-12, and eight refined Todo roots waited behind it
// through the night while the queue alert was all that told the owner.
export function asksOwner(root) {
  const park = parkedRecords(root?.issue?.comments ?? []).at(-1);
  return park !== undefined && ["ask", "keep"].includes(planOfPark(park).act);
}

// What the queue alert tells the owner about a root in flight (idle.mjs
// alertText): the issue's title, and its newest park as the issue's comment
// holds it, or null when no park says why the root stopped. The pick's
// `reason` carries the same park wrapped in the classifier's and the
// route's own words, which read as a status line and not as a message.
export function flightFacts(root) {
  const park = parkedRecords(root?.issue?.comments ?? []).at(-1);
  return {
    title: String(root?.issue?.title ?? root?.title ?? ""),
    park: park ? { blocked: String(park.blocked ?? ""), unblocksWhen: String(park.unblocksWhen ?? "") } : null,
  };
}

const WAITED = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/u;

// An explicit wait for another repository cannot be advanced by this build
// queue. Like an owner-only wait, it can leave room for one independent root.
// No park is released here; reask still checks the named dependency.
export function waitsElsewhere(root, repository) {
  const park = parkedRecords(root?.issue?.comments ?? []).at(-1);
  const external = WAITED.exec(awaitedOf(String(park?.blocked ?? ""))?.on ?? "")?.[1];
  return Boolean(repository && external && external.toLowerCase() !== repository.toLowerCase());
}


// The issues of this repository that a root in flight waits for: its open
// blockers, the issue its newest park waits for (ask.mjs waitPark), and in
// turn everything those wait for (ahead.mjs waitsOn). The build and refine
// queues still start these (route-next.mjs startable), because holding them back
// as well would leave the root waiting on work that never starts, and that
// holds for a blocker's own blocker as much as for the blocker.
export function awaitedBy(root, line, repository) {
  const here = (name) => String(name ?? "").toLowerCase() === String(repository ?? "").toLowerCase();
  const own = line.family(root.issueNumber);
  const blockers = [...own]
    .flatMap((member) => line.openBlockers(member))
    .filter((blocker) => here(blocker?.repository) && !own.has(blocker.number))
    .map(({ number }) => number);
  const park = parkedRecords(root?.issue?.comments ?? []).at(-1);
  const wait = WAITED.exec(awaitedOf(String(park?.blocked ?? ""))?.on ?? "");
  const waited = wait && (wait[1] === undefined || here(wait[1])) ? [Number(wait[2])] : [];
  return line.waitsOn([...blockers, ...waited]).filter((number) => !own.has(number));
}
