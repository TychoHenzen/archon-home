// The comment that names a follow-up on the issue it follows (#163). Its
// marker lets a run that stopped halfway finish without filing a second
// follow-up: the marker holds the follow-up's number and a short key of the
// owner's words.
import { createHash } from "node:crypto";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { normalized } from "./result-follow-up-text.mjs";

const { requireCap } = await importDodGuard("lib", "github-text.mjs");

const MARKER = /<!-- pbi-result-follow-up to=#(\d+) words=([0-9a-f]{12}) -->/gu;

const keyOf = (words) => createHash("sha1").update(normalized(words)).digest("hex").slice(0, 12);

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
    `<!-- pbi-result-follow-up to=#${number} words=${keyOf(words)} -->`,
  ].join("\n\n");
  return requireCap("comment", note, "the note on the issue");
}

// The follow-up an earlier run filed for these words, from the newest marker
// among the issue's comment bodies, or null.
export function filedFor(bodies, words) {
  const key = keyOf(words);
  const markers = bodies.flatMap((body) => [...String(body ?? "").matchAll(MARKER)]);
  const found = markers.filter((match) => match[2] === key).at(-1);
  return found ? Number(found[1]) : null;
}
