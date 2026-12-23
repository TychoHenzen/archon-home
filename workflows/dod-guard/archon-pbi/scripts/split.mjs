// Which sub-issues deliver on their own under a parent that is open and In
// Progress, and which open pull requests a held group still leaves out.
//
// dod-guard's classifier makes a sub-issue a root of its own only while its
// parent's Project status is Backlog. Under an In Progress parent every
// sub-issue folds into the parent's group, which is held for each sub-issue
// not closed yet, so no queue took a sub-issue that already had its own
// branch and pull request. On CardCleaner, #585 was reopened as In Progress
// on 2026-12-21, and #591, #593, #596 and #603 stood still with open pull
// requests for more than two days: no failed run, no hold, no question.
//
// The pack cannot change the classifier, so classify (queue.mjs) reads the
// snapshot through `detachDelivered` first: each such sub-issue loses its
// parent link, and the classifier then reads it as a root of its own. A
// parent that is delivered as one pull request (it has a pull request, a
// branch of its own or an active checkpoint) stays whole, and so does a
// sub-issue with neither a branch nor a pull request, which still belongs to
// its parent's delivery.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ownBranch } from "./in-flight.mjs";

const { fieldValue, numberOf } = await importDodGuard("lib", "closure-index.mjs");

const isOpen = (issue) => String(issue?.state ?? "").toLowerCase() === "open";
const itemNumber = (item) => Number(item?.content?.number ?? item?.number);
const pullsOf = (item) => [fieldValue(item, "Linked pull requests") ?? []].flat();
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// The number of the parent the Project's Parent issue field names, or the
// issue's own parent when the item has no such field (the classifier's rule).
// A parent in another repository is none of the queue's.
function parentOf(taken, issue, item) {
  const field = (item?.fields ?? []).some(({ name }) => name === "Parent issue");
  const reference = field ? fieldValue(item, "Parent issue") : issue.parent;
  const elsewhere = reference?.repository && !sameName(reference.repository, taken.repository);
  return elsewhere ? null : numberOf(reference);
}

// Whether the issue has a branch or a pull request of its own.
const ownDelivery = (taken, issue, item) =>
  pullsOf(item).length > 0 || (taken.branches ?? []).some(ownBranch(issue.number));

// Whether the issue is open and In Progress and its sub-issues deliver it:
// it has no delivery of its own and no active checkpoint.
function deliveredBySubIssues(taken, issue, item) {
  const status = fieldValue(item, "Status");
  const progressing = String(status?.name ?? status) === "In Progress";
  return isOpen(issue) && progressing && issue.activeCheckpoint !== true && !ownDelivery(taken, issue, item);
}

// The snapshot without the Parent link of each issue in `cut`.
function without(taken, cut) {
  const apart = (fields) => fields.map((field) => (field?.name === "Parent issue" ? { ...field, value: null } : field));
  const item = (found) => (cut.has(itemNumber(found)) ? { ...found, fields: apart(found.fields ?? []) } : found);
  const issue = (found) => (cut.has(found.number) ? { ...found, parent: null } : found);
  return { ...taken, issues: taken.issues.map(issue), items: taken.items.map(item) };
}

// The snapshot with each open sub-issue that has a branch or a pull request
// of its own cut from a parent its sub-issues deliver. Anything else is the
// snapshot as it was.
export function detachDelivered(taken) {
  const items = new Map((taken.items ?? []).map((item) => [itemNumber(item), item]));
  const issues = taken.issues ?? [];
  const splitting = new Set(
    issues.filter((issue) => deliveredBySubIssues(taken, issue, items.get(issue.number))).map(({ number }) => number),
  );
  const cut = new Set(
    issues
      .filter((issue) => isOpen(issue) && items.has(issue.number))
      .filter((issue) => splitting.has(parentOf(taken, issue, items.get(issue.number))))
      .filter((issue) => ownDelivery(taken, issue, items.get(issue.number)))
      .map(({ number }) => number),
  );
  return cut.size === 0 ? taken : without(taken, cut);
}

// The open sub-issues of a held group that have an open pull request of their
// own that the group's root does not share: what the queues leave out, and
// must say so. `records` are the classifier's records of the group.
export function leftOut(records, rootIssueNumber) {
  const root = records.find(({ issueNumber }) => issueNumber === rootIssueNumber);
  const shared = new Set((root?.pullRequests ?? []).map(({ number }) => number));
  const opened = ({ state, number }) => sameName(state, "open") && !shared.has(number);
  return records
    .filter(({ issueNumber, issue }) => issueNumber !== rootIssueNumber && isOpen(issue))
    .map(({ issueNumber, pullRequests }) => ({
      issue: issueNumber,
      pulls: pullRequests.filter(opened).map(({ number }) => number),
    }))
    .filter(({ pulls }) => pulls.length > 0);
}
