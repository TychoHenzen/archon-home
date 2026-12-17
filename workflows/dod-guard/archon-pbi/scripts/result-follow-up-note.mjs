// The comment that names a follow-up on the issue it follows (#163). Its mark
// says the note was posted, so a run that filed the follow-up and then failed
// to post the note posts it on the rerun, and a run that finds the note posts
// no second one. The follow-up itself is found by the mark in its own body
// (result-follow-up-find.mjs), never by this comment.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { holdsMark, noteMark } from "./result-follow-up-mark.mjs";

const { requireCap } = await importDodGuard("lib", "github-text.mjs");

// `took` says whether the result's line also left the issue's checklist and
// its pull request's, or the spec never carried it.
export function movedNote({ issue, number, words, took }) {
  const after = took
    ? "The line is off this issue's checklist and its pull request's, so the pull request can merge."
    : "This issue's spec carries no line for it, so its pull request can merge.";
  const why = `Only the merged code running in normal use can show this result, so the pull request of #${issue}`;
  const where = `It waits word for word in follow-up #${number}, which no queue refines or builds, and which the`;
  const note = [
    `## Result moved to follow-up #${number}`,
    `${why} cannot show it before it merges: ${words}`,
    `${where} follow-up queue checks once #${issue} has closed. ${after}`,
    noteMark({ number, words }),
  ].join("\n\n");
  return requireCap("comment", note, "the note on the issue");
}

// Whether one of the issue's comment bodies is the note of follow-up `number`
// for these words.
export const isNoted = (bodies, { number, words }) => {
  const mark = noteMark({ number, words });
  return bodies.some((body) => holdsMark(body, mark));
};
