// Applies what changed on a few active issues to a saved Project snapshot, so the pick can decide again
// without reading the whole Project (changes.mjs says which issues, details.mjs reads them). The patch
// replaces the issue's title, body, comments, parent, sub-issues and blockers in the saved record, the
// Status and Parent issue fields in its Project item when they moved, and its place among the open epics.
// Anything it cannot place in the saved snapshot makes it answer `whole`, and the pick reads the whole
// Project: an issue the snapshot lacks, more than one page of comments, sub-issues or blockers, an issue
// that closed or reopened, and a sub-issue link whose other end the pick did not read again.
import { PAGE } from "./details.mjs";
import { EPIC_LABEL } from "./epic.mjs";

const lower = (value) => String(value ?? "").toLowerCase();
const sameRepository = (left, right) => lower(left) === lower(right);
const reference = ({ repository, number }) => ({ repository: repository.nameWithOwner, number });
const cut = (list) => list.totalCount > list.nodes.length;
const comment = ({ databaseId, body, authorAssociation }) => {
  return { id: databaseId, body, author_association: authorAssociation };
};
const blocker = (found) => ({ ...reference(found), state: lower(found.state) });

// The saved issue `record` as GitHub reads it now (`read`), or why it cannot say.
function recordOf(record, read) {
  if (lower(read.state) !== lower(record.state)) {
    return { whole: `#${record.number} was closed or reopened` };
  }
  if ([read.comments, read.subIssues, read.blockedBy].some(cut)) {
    return { whole: `#${record.number} has more than ${PAGE} comments, sub-issues or blockers` };
  }
  return {
    record: {
      ...record,
      title: read.title,
      body: read.body === "" ? null : read.body,
      parent: read.parent ? reference(read.parent) : null,
      children: read.subIssues.nodes.map(reference),
      blockedBy: read.blockedBy.nodes.map(blocker),
      comments: read.comments.nodes.map(comment),
    },
  };
}

// The item's fields with the ones in `moved` (a name and its new value) set, or null when it lacks one.
function fieldsOf(item, moved) {
  const names = new Set((item.fields ?? []).map(({ name }) => name));
  if (Object.keys(moved).some((name) => !names.has(name))) {
    return null;
  }
  return item.fields.map((field) => (field.name in moved ? { ...field, value: moved[field.name] } : field));
}

// The fields of an item that a change moved: its Status, and its Parent issue as the patched record has it.
const movedBy = ({ status, was, parent }, record) => ({
  ...(was.status === status ? {} : { Status: status }),
  ...(was.parent === parent ? {} : { "Parent issue": record.parent }),
});

// The record and the item of one changed issue, patched, or why they cannot be.
function patchedPair({ issue, item }, change, read) {
  const patched = recordOf(issue, read);
  if (patched.whole) {
    return patched;
  }
  const moved = movedBy(change, patched.record);
  const fields = moved.Status === null ? null : fieldsOf(item, moved);
  if (fields === null) {
    return { whole: `the snapshot's item for #${change.number} cannot take its Status` };
  }
  return { issue: patched.record, item: { ...item, fields } };
}

// The [parent, child] records of every sub-issue link that a record of `here` names at either end.
function linksOf(here, ours) {
  return [...here.values()].flatMap((one) => [
    ...one.children.filter(ours).map((child) => [one, here.get(child.number)]),
    ...(ours(one.parent) ? [[here.get(one.parent.number), one]] : []),
  ]);
}

const bothEnds = (parent, child) =>
  parent?.children.some(({ number }) => number === child?.number) && child?.parent?.number === parent.number;

// Whether the issues around a changed one still agree on who is whose child. The classifier reads the
// Project's Parent issue field, a parent's children and a child's parent, and holds a root whose three
// disagree, so a link the pick read at one end only (a sub-issue that is Done, or a parent that is not
// active) cannot be patched. Only the links that touch a changed issue are checked.
function agrees(issues, repository, changed) {
  const numbers = new Set(changed.map(({ number }) => number));
  const ours = (link) => Boolean(link) && sameRepository(link.repository, repository);
  const here = new Map(issues.filter(ours).map((one) => [one.number, one]));
  const touching = ([parent, child]) => numbers.has(parent?.number) || numbers.has(child?.number);
  return linksOf(here, ours).filter(touching).every(([parent, child]) => bothEnds(parent, child));
}

// The position of each issue and each item of `repository` in the snapshot, by issue number.
function positions({ issues, items }, repository) {
  const indexed = (list, found, numberOf) =>
    new Map(list.flatMap((one, at) => (sameRepository(found(one), repository) ? [[numberOf(one), at]] : [])));
  return {
    issues: indexed(issues, (one) => one.repository, (one) => one.number),
    items: indexed(items, (one) => one.content?.repository, (one) => one.content.number),
  };
}

const isEpic = (read) => lower(read.state) === "open" && read.labels.nodes.some(({ name }) => name === EPIC_LABEL);

// Applies one change to `state` in place, or answers why it cannot.
function applyOne({ state, at }, change, read) {
  const [issueAt, itemAt] = [at.issues.get(change.number), at.items.get(change.number)];
  if (issueAt === undefined || itemAt === undefined) {
    return { whole: `the snapshot lacks #${change.number}` };
  }
  const patched = patchedPair({ issue: state.issues[issueAt], item: state.items[itemAt] }, change, read);
  if (patched.whole) {
    return patched;
  }
  [state.issues[issueAt], state.items[itemAt]] = [patched.issue, patched.item];
  state.epics[isEpic(read) ? "add" : "delete"](change.number);
  return null;
}

// `snapshot` with the `changed` active issues (changes.mjs) read again as `details`, or `{ whole }` naming
// what the patch cannot place. `repository` is the snapshot's own.
export function patchSnapshot(snapshot, { repository, changed, details }) {
  const state = { issues: [...snapshot.issues], items: [...snapshot.items], epics: new Set(snapshot.epics ?? []) };
  const at = positions(snapshot, repository);
  const refused = changed.map((change) => applyOne({ state, at }, change, details.get(change.number))).find(Boolean);
  if (refused) {
    return refused;
  }
  if (!agrees(state.issues, repository, changed)) {
    return { whole: "a sub-issue link changed at one end that the pick did not read again" };
  }
  const epics = [...state.epics].sort((left, right) => left - right);
  return { snapshot: { ...snapshot, issues: state.issues, items: state.items, epics } };
}
