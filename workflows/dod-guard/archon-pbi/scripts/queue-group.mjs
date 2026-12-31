import { asksOwner, awaitedBy, flightFacts, inFlightBranch, waitsElsewhere } from "./in-flight.mjs";
import { policyCandidate } from "./policy-candidate.mjs";
import { replyGroup } from "./reply.mjs";
import { leftOut } from "./split.mjs";

function membersOf(found) {
  const children = (found.records ?? [])
    .map(({ issueNumber }) => issueNumber)
    .filter(number => number !== found.rootIssueNumber);
  return [found.rootIssueNumber, ...children];
}

function policyOf(group, taken, rootIssueNumber) {
  if (group.kind !== "in-progress") return {};
  const policy = policyCandidate(taken, rootIssueNumber);
  return policy ? { policy } : {};
}

function unfinishedTodoOf(group, { taken, today, summarize, onlyItsBranch }) {
  if (!group.unfinishedBranch || group.projectStatus !== "Todo") return false;
  return onlyItsBranch(taken, today, group.rootIssueNumber, summarize);
}

function flightDetails(root, group, { taken, line }) {
  const closed = String(root?.issue?.state ?? "").toLowerCase() === "closed";
  const inFlight = inFlightBranch(group, taken.branches, closed);
  return {
    inFlight,
    asking: inFlight !== "" && asksOwner(root),
    externalWait: inFlight !== "" && waitsElsewhere(root, taken.repository),
    ...(inFlight ? flightFacts(root) : {}),
    awaits: inFlight ? awaitedBy(root ?? { issueNumber: group.rootIssueNumber }, line, taken.repository) : [],
  };
}

function leftOutOf(group, found, findLeftOut) {
  return group.kind === "hold" ? findLeftOut(found.records, found.rootIssueNumber) : [];
}

export function queueGroup(found, { taken, today, summarize, line, freed, onlyItsBranch, aheadOf, leftOut }) {
  const root = (found.records ?? []).find(({ issueNumber }) => issueNumber === found.rootIssueNumber);
  const group = summarize(found);
  const members = membersOf(found);
  return {
    ...replyGroup(group, root?.issue?.comments ?? []),
    unfinishedTodo: unfinishedTodoOf(group, { taken, today, summarize, onlyItsBranch }),
    ...flightDetails(root, group, { taken, line }),
    members,
    ...policyOf(group, taken, found.rootIssueNumber),
    ahead: aheadOf(group, members, line, freed, summarize),
    leftOut: leftOutOf(group, found, leftOut),
  };
}
