// What a split leaves on its original, and what the queues make of it
// (slices-file.mjs files the split, epic.mjs routes the original).
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");

// The comment slices-file.mjs posts on an issue it has split, because it is an
// epic or because it asks for several things that each deliver alone
// (commands/refine-spec.md, "Split a composite issue"). The new issues carry
// its work and each is refined on its own, so the gate step neither moves the
// split issue nor asks the owner about it.
export const SPLIT = Object.freeze({ heading: "## Split into separate issues", marker: "<!-- pbi-split -->" });

export const wasSplit = (comments) => trustedRecords(comments, SPLIT).length > 0;

// The issues a split comment lists, one bullet each.
export const listedSlices = (comment) =>
  [...String(comment ?? "").matchAll(/^- #(\d+)\b/gmu)].map(([, number]) => Number(number));

const SUPERSEDED = /^issue #(\d+) is superseded by #(\d+)$/u;

// Whether a split root is ready to close: it carries refine-spec's split
// comment, and the classifier holds it only because the issues that replaced
// it name it in their supersedes records, every one of them now closed.
// dod-guard's closure plan closes such a root itself once it has verified the
// delivery of every replacement (TychoHenzen/dod-guard#1368). It leaves the
// root held when a replacement closed any other way, such as a duplicate or by
// hand, and then every issue blocked by the root would wait for good.
// refine-spec closes that root instead. `states` maps an
// issue number to the snapshot's "open" or "closed"; a replacement the
// snapshot lacks counts as open. The root must be open too: the classifier
// still holds a closed root (write-off #64 was held after it closed), and a
// closed epic sent to refinement would take a refine-spec session on every
// refine run.
export function splitDelivered(group, { comments = [], states = new Map() } = {}) {
  const open = states.get(group.rootIssueNumber) === "open";
  if (!open || group.kind !== "hold" || group.reasons.length === 0 || !wasSplit(comments)) {
    return false;
  }
  return group.reasons.every((reason) => {
    const match = SUPERSEDED.exec(reason);
    return match !== null && Number(match[1]) === group.rootIssueNumber && states.get(Number(match[2])) === "closed";
  });
}

// The replacements that hold the group's root, or null when anything else
// holds it too.
function heldBySlices({ kind, reasons, rootIssueNumber }) {
  if (kind !== "hold") {
    return [];
  }
  const named = reasons.map((reason) => SUPERSEDED.exec(reason));
  const others = named.some((match) => match === null || Number(match[1]) !== rootIssueNumber);
  return others ? null : named.map((match) => Number(match[2]));
}

// Why a split root goes back to refinement to have its split finished, or "".
// The split comment is posted before the supersedes records are written, so a
// run that stopped between the two leaves the root unheld, or held by only some
// of its slices. An unheld root in Todo would be built whole beside its own
// slices, and one held by some would close before the others deliver.
// A slice the snapshot does not hold counts for nothing, because the classifier
// would not read its record either, and the root would come back on every run.
export function unfinishedSplit(group, { comments = [], states = new Map() }) {
  const number = group.rootIssueNumber;
  const known = (slice) => states.has(slice);
  const listed = listedSlices(trustedRecords(comments, SPLIT).at(-1)?.body).filter(known);
  const holding = heldBySlices(group);
  if (states.get(number) !== "open" || listed.length === 0 || holding === null) {
    return "";
  }
  const missing = listed.filter((slice) => states.get(slice) === "open" && !holding.includes(slice));
  if (group.kind === "hold" && missing.length === 0) {
    return "";
  }
  return (
    `issue #${number} was split, but not every new issue is marked as replacing it, ` +
    "so refinement finishes the split"
  );
}
