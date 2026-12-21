// The issue a filed discovery becomes: its layout for refinement and the
// sources it names. A combined housekeeping issue is fitted to its size limit
// in combined-fit.mjs.
import { refMarker } from "../../archon-pbi/scripts/discoveries.mjs";
import { pbiIssue } from "../../archon-shared/scripts/backlog.mjs";
import { combinedText } from "./combined-fit.mjs";
import { PLAYER_BODY_LIMIT, targetOf, text } from "./decisions.mjs";
import { contextLines, NOTE, questionLines } from "./issue-parts.mjs";

// Where the records came from: each root and the run that found it there. In
// an issue filed in another repository a bare #12 would name that
// repository's issue, so the root is named with its own repository there.
export function sourcesOf(refs, queue, target) {
  const byRef = new Map(queue.records.map((record) => [record.ref, record]));
  const home = target && target !== queue.repository ? queue.repository : "";
  const label = ({ issue, queue: kind, run }) => `${home}#${issue} (${kind ? `pbi-${kind}-queue ` : ""}run ${run})`;
  return [...new Set(refs.map((ref) => label(byRef.get(ref))))].join(", ");
}

// `Found by` names the sources of the records that made it in, and the branch
// the issue was checked against.
function foundLine(queue, decision, refs) {
  const target = targetOf(queue, decision.repository) || queue.repository;
  const at = target === queue.repository ? queue.base.branch : `${queue.repository}'s ${queue.base.branch}`;
  const sources = sourcesOf(refs, queue, target);
  return `Found by ${sources}, and checked against ${at} at ${queue.base.sha} by pbi-discovery-queue.`;
}

// A filed discovery's issue, in add-backlog-idea's layout so the refine queue
// takes it from Backlog. The markers let a pass that stopped after the create
// find the issue again, and the build queue reads them to take the issue after
// the owner's own (route-next.mjs). `fit` holds a combined issue's `items` and the
// corrections `moved` into it, each `{ refs, text, from }`.
function layOut(queue, decision, fit) {
  const combined = decision.kind === "housekeeping";
  const refs = combined ? fit.items.flatMap((item) => item.refs) : decision.refs;
  const lines = [
    `# ${text(decision.title)}`,
    ...[...refs, ...fit.moved.flatMap((item) => item.refs)].map(refMarker),
    "## Idea",
    "",
    text(decision.idea),
    "",
    "## Context",
    "",
    ...contextLines(decision, fit),
    "",
    foundLine(queue, decision, refs),
    ...(combined ? ["", NOTE] : []),
    ...questionLines(decision),
  ];
  return { ...pbiIssue(lines.join("\n")), refs, moved: fit.moved, over: [] };
}

// A player issue is filed whole or not at all, so that refinement can quote it
// whole: one over PLAYER_BODY_LIMIT decides none of its records, which stay
// undecided for the next run to write up again, and `tooLong` says by how much.
// A text with a problem of its own, such as a body past GitHub's limit, is
// refused as before.
function playerText(made) {
  if (made.problem !== "" || made.body.length <= PLAYER_BODY_LIMIT) {
    return made;
  }
  return { ...made, refs: [], tooLong: { length: made.body.length, limit: PLAYER_BODY_LIMIT } };
}

// `carried` holds the corrections to move into a combined issue, oldest first
// (combinedText says which fit).
export function issueTextOf(queue) {
  return (decision, carried = []) => {
    const lay = (fit) => layOut(queue, decision, fit);
    const housekeeping = decision.kind === "housekeeping";
    return housekeeping ? combinedText(lay, decision, carried) : playerText(lay({ items: [], moved: [] }));
  };
}
