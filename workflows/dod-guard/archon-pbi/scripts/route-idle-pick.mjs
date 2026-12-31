// Explain why a queue cannot take a root, including held and independent delivery work.
import { inFlightRoots, heldByFlight, inFlightReason } from "./route-flight.mjs";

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
export function idlePick(queue, classified, { mine, wait, readiness }) {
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
