// Build/refine queue admission constraints from roots already in flight.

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

// Allow one independent root beside a user or external wait (write-off Dec 9–10,
// archon-home #294). No third branch starts, and in-repository blockers retain priority.
export function heldByFlight(groups) {
  const flights = inFlightRoots(groups);
  const canWaitBeside = (group) => group.asking === true ||
    (group.externalWait === true && (group.awaits ?? []).length === 0);
  return flights.length > 1 || flights.some((group) => !canWaitBeside(group));
}

// Merge gates hold every Todo root, but refine still unblocks awaited roots and owner replies.
// This avoids the Dec 5 write-off deadlock where ready Todo roots blocked their own prerequisite.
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
  return `Todo roots wait while ${root} is in flight on ${first.inFlight} with no pull request${others}. ` +
    `${root} waits because ${why}`;
}
