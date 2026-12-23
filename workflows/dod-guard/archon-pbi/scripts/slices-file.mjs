// Files a composite issue as one issue per slice, so that a stop at any point
// loses no work and builds nothing twice.
//
// A supersedes record holds the original back from every queue. A split that
// wrote it with the first slice and then stopped left the original held for
// good, with the other slices never filed. So the order here is:
//
//   1. Check the whole plan. Nothing is filed for a plan with a fault.
//   2. File every slice marked as unreleased and blocked by the original, so
//      no queue takes one while its siblings may still be missing.
//   3. Post the split comment, the moment from which the split stands.
//   4. Release the slices: unlink the original, write the supersedes records.
//
// A stop before 3 leaves the original as it was. The next pass keeps the
// leftovers that its own plan would file again and closes the rest. A stop
// after 3 sends the original back to refinement (epic.mjs epicGroup), and
// `finishSlices` does step 4 again from the comment alone.
import { createIssue, inBacklog, linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { postComment } from "./discoveries.mjs";
import { ready } from "./slices-check.mjs";
import {
  blockBy,
  blockersOf,
  leftoversOf,
  readOne,
  readOriginal,
  retire,
  unblock,
  writeBody,
} from "./slices-github.mjs";
import { alsoReplaced, keyOf, marked, released, replacedBy, splitText } from "./slices-text.mjs";
import { listedSlices, SPLIT } from "./split-state.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");

export function clearLeftovers(run, at, keep = new Set()) {
  const gone = leftoversOf(run, at).filter(({ key }) => !keep.has(key));
  gone.forEach(({ number }) => retire(run, { repository: at.repository, issue: number }));
  return gone.map(({ number }) => number);
}

function fileOne(run, { at, slice, found, scratch }) {
  const { title, labels } = slice;
  const kept = found.get(keyOf(slice));
  const text = marked({ ...slice, of: at.issue });
  const what = `filing the slice ${slice.key} of #${at.issue}`;
  return kept ?? createIssue(run, { repository: at.repository, title, body: text, labels, scratch, what });
}

// Every slice filed, blocked by the original and by all that blocks it, and in
// Backlog. The original's link goes on first: it is what keeps a queue away.
function fileAll(run, { at, slices, original, scratch }) {
  const project = linkedProject(run, at.repository);
  const inherited = blockersOf(run, at)
    .filter(({ state }) => state === "open")
    .map(({ id }) => id);
  const found = new Map(leftoversOf(run, at).map(({ key, number }) => [key, number]));
  const ids = new Map();
  return slices.map((slice) => {
    const number = fileOne(run, { at, slice, found, scratch });
    const here = { repository: at.repository, issue: number };
    blockBy(run, here, [original.id, ...inherited, ...slice.needs.map((key) => ids.get(key))]);
    inBacklog(run, { ...here, project });
    ids.set(slice.key, readOne(run, here).id);
    return { ...slice, number };
  });
}

export function fileSlices(run, given) {
  const { at, original, slices } = ready(run, given);
  const { plan, scratch } = given;
  clearLeftovers(run, at, new Set(slices.map(keyOf)));
  const filed = fileAll(run, { at, slices, original, scratch });
  postComment(run, { ...at, body: splitText({ ...plan, slices: filed }), scratch });
  return finishSlices(run, { ...at, scratch });
}

// Step 4 for one open slice. A slice that was released before is left as it
// is, so a second pass writes nothing.
function release(run, { at, original, names, scratch }) {
  const { body } = readOne(run, at);
  const next = released(body, at.repository, names);
  if (
    next !==
    String(body ?? "")
      .replace(/\r\n/gu, "\n")
      .trimEnd()
  ) {
    writeBody(run, { ...at, body: next, scratch });
  }
  const read = replacedBy(readOne(run, at).body, at.repository);
  if (!read.includes(original)) {
    throw new Error(`#${at.issue} was written, but its supersedes record does not name #${original}`);
  }
}

// Releases every open slice the split comment lists, and says which are left.
export function finishSlices(run, { repository, issue, scratch }) {
  const original = readOriginal(run, { repository, issue });
  const comment = trustedRecords(original.comments, SPLIT).at(-1);
  if (comment === undefined) {
    throw new Error(`#${issue} has no split comment, so there is nothing to finish`);
  }
  const slices = listedSlices(comment.body).map((number) => {
    const { state, state_reason: reason, title } = readOne(run, { repository, issue: number });
    return { number, title, state, reason: reason ?? null };
  });
  const open = slices.filter(({ state }) => state === "open").map(({ number }) => ({ repository, issue: number }));
  // Every link goes before any record: the first record holds the original,
  // and a slice still blocked by a held original would wait for good.
  open.forEach((at) => unblock(run, at, original.id));
  const names = [issue, ...replacedBy(original.body, repository), ...alsoReplaced(comment.body)];
  open.forEach((at) => release(run, { at, original: issue, names, scratch }));
  return { issue, slices, open: open.length };
}
