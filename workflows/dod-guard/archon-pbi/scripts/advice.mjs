// The whole of a quiet hold's reason, in a comment of its own beside a hold
// comment that quotes only its start: the reason is what the resolver said
// the next run should try. Only the newest hold's advice stays on an issue.
// holdIssue removes older ones when it holds, and reask removes them all
// once its retry note quotes the reason.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { askGh } from "./answers.mjs";
import { oneLine } from "./route.mjs";

const RECORDS = ["lib", "comment-record.mjs"];
const { recordPrefix, trustedRecords } = await importDodGuard(...RECORDS);

const ADVICE = Object.freeze({
  heading: "## Why the workflow held this issue",
  marker: "<!-- pbi-hold advice -->",
});
const INTRO =
  "The hold comment quotes only the start of this. " +
  "The next run that tries this issue reads all of it.";

export function adviceBody(reason) {
  return `${[recordPrefix(ADVICE), INTRO, oneLine(reason)].join("\n\n")}\n`;
}

function reasonIn(body) {
  const text = body.slice(recordPrefix(ADVICE).length).trim();
  return oneLine(text.startsWith(INTRO) ? text.slice(INTRO.length) : text);
}

// Each advice comment a trusted author left, as its id and reason.
// `comments` is the issue's comment list, oldest first, and so is this.
export function adviceOn(comments) {
  return trustedRecords(comments, ADVICE).map(({ commentId, body }) => ({
    id: commentId,
    reason: reasonIn(body),
  }));
}

const gh = askGh();

export function deleteComment(repository, id) {
  const path = `repos/${repository}/issues/comments/${id}`;
  gh(["api", "--method", "DELETE", path]);
}

// Removes each comment `ids` names with `deps.drop`, going on past one that
// fails. Returns why the ones that stayed did, or "".
export function dropAdvice(deps, repository, ids) {
  const failed = [];
  for (const id of ids) {
    try {
      deps.drop(repository, id);
    } catch (error) {
      failed.push(oneLine(error.message));
    }
  }
  return failed.join("; ");
}
