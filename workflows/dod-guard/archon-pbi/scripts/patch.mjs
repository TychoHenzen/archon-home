// Applies what changed on a few active issues to a saved Project snapshot, so the pick can decide again
// without reading the whole Project (changes.mjs says which issues, details.mjs reads them). The patch
// replaces the issue's title, body, comments, parent, sub-issues and blockers in the saved record, the
// Status and Parent issue fields in its Project item when they moved, and its place among the open epics.
// Anything it cannot place in the saved snapshot makes it answer `whole`, and the pick reads the whole
// Project: an issue the snapshot lacks, more than one page of comments, sub-issues or blockers, an issue
// that closed or reopened, and a sub-issue link whose other end the pick did not read again (links.mjs).
import { agrees } from "./links.mjs";
import { isEpic, recordOf, sameRepository } from "./record.mjs";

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

// The position of each issue and each item of `repository` in the snapshot, by issue number.
function positions({ issues, items }, repository) {
  const indexed = (list, found, numberOf) =>
    new Map(list.flatMap((one, at) => (sameRepository(found(one), repository) ? [[numberOf(one), at]] : [])));
  return {
    issues: indexed(issues, (one) => one.repository, (one) => one.number),
    items: indexed(items, (one) => one.content?.repository, (one) => one.content.number),
  };
}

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
