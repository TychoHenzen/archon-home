// Moves a result that only the merged code can show into a follow-up issue,
// word for word (#163). A pull request cannot show such a result before it
// merges, and dod-guard's merge check refuses a pull request with any
// unticked line, so a line like that stopped #89's pull request #108 at the
// merge until the owner moved it by hand (#121). A script does the move, not
// a session, so the follow-up always has the shape pbi-follow-up-queue reads
// (result-follow-up.mjs). Every GitHub call goes through
// `run(command, args)`, which returns { status, stdout, stderr }.
import { createIssue, inBacklog, linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { listComments, postComment } from "./discoveries.mjs";
import { readBody, takeLine } from "./result-follow-up-bodies.mjs";
import { itemsHolding } from "./result-follow-up-checklist.mjs";
import { filedFor, movedNote } from "./result-follow-up-note.mjs";
import { followUpBody, followUpTitle, measuredLine, outOfScopeLine } from "./result-follow-up-text.mjs";

// A line that is not on the issue's checklist, with no follow-up filed for
// it yet, throws here, before anything is filed.
function requireLine(run, { take, repository, issue, words }, earlier) {
  if (!take || earlier !== null) {
    return;
  }
  const held = itemsHolding(readBody(run, { repository, kind: "issues", number: issue }), words);
  if (held.length !== 1) {
    const found = `${held.length} Measured lines that hold those words`;
    throw new Error(`#${issue}'s checklist has ${found}, not the one line to move`);
  }
}

// Files the follow-up and names it on the issue.
function fileNew(run, { repository, issue, what, line, words, take, scratch }) {
  // ASSUMPTION: a follow-up carries no labels. The follow-up queue reads its
  // body and the Project alone, and a label that a repository lacks would
  // fail the filing.
  const title = followUpTitle({ issue, what });
  const body = followUpBody({ issue, line });
  const number = createIssue(run, { repository, title, body, scratch, what: `filing the follow-up of #${issue}` });
  postComment(run, { repository, issue, body: movedNote({ issue, number, words, took: take }), scratch });
  return number;
}

// The result's line off the issue's checklist, with the bullet in its
// `## Out of scope`, and off the pull request's checklist when there is one.
function takeLines(run, { repository, issue, pull, words, scratch }, bullet) {
  const issueLine = takeLine(run, { repository, kind: "issues", number: issue }, { words, bullet, scratch });
  const target = { repository, kind: "pulls", number: pull };
  const pullLine = Number.isInteger(pull) && takeLine(run, target, { words, scratch });
  return { issueLine, pullLine };
}

// Files the follow-up of the result `words`, puts it on the Project in
// Backlog, and names it on the issue. With `take`, the result's line also
// leaves the issue's checklist and, given `pull`, the pull request's. A run
// that stopped halfway is run again with the same arguments: the marker in
// its note on the issue gives the follow-up it filed, and every step it
// already did is skipped. The follow-up is on the Project before the line
// leaves, because the follow-up queue sees only the Project's issues.
// Returns { number, reference, outOfScope, issueLine, pullLine }.
export function fileFollowUp(run, args) {
  const { repository, issue, what, command, words, take } = args;
  const line = measuredLine({ what, command, words });
  const earlier = filedFor(listComments(run, repository, issue).map((comment) => comment.body), words);
  requireLine(run, args, earlier);
  const number = earlier ?? fileNew(run, { ...args, line });
  inBacklog(run, { repository, issue: number, project: linkedProject(run, repository) });
  const outOfScope = outOfScopeLine({ issue, number, what });
  const taken = take ? takeLines(run, args, outOfScope) : { issueLine: false, pullLine: false };
  return { number, reference: `#${number}`, outOfScope, ...taken };
}
