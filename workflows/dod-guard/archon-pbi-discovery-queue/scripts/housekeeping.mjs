// A repository's combined housekeeping issues: which of them a run still adds
// records to, and the corrections left on one that is no longer built.
//
// The build queue skips an issue refinement split (its `<!-- pbi-split -->`
// comment) and an issue that another open issue replaces (that issue's
// supersedes record). A record tracked on such an issue is a comment that no
// queue builds, so a run files a new combined issue instead, and moves the
// corrections that were left on the split one into it.
import { TRUSTED_AUTHORS, listComments, markedRefs } from "../../archon-pbi/scripts/discoveries.mjs";
import { wasSplit } from "../../archon-pbi/scripts/epic.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { HOUSEKEEPING, oneLine } from "./decisions.mjs";

const { indexSnapshot } = await importDodGuard("lib", "closure-index.mjs");
const { rootsNaming, supersedesRecords } = await importDodGuard("lib", "supersedes-record.mjs");

const FOUND_BY = /^(?:Found by|Moved from) .+; added by pbi-discovery-queue run `[^`]*`\.$/u;
const MARKER_LINE = /^<!-- pbi-discovery \d+\/\d+\/\d+ -->$/u;

// The comment a run posts on an open combined issue for the records it adds:
// one marker per record, the new evidence, and where it was found.
export const trackedBody = ({ markers, comment, from }) => [...markers, comment, "", from].join("\n");

// The line that ends such a comment for a correction moved from `issue`, a
// combined issue refinement split (correctionOf reads it as a source line).
export const movedFrom = (issue, runId) => {
  const why = "which was split before this correction was added to it";
  return `Moved from #${issue}, ${why}; added by pbi-discovery-queue run \`${runId}\`.`;
};

// The correction such a comment holds: the refs it was posted for and its text
// as one line, or null for any other comment, a stranger's included.
export function correctionOf(comment) {
  if (!TRUSTED_AUTHORS.has(comment?.author_association)) {
    return null;
  }
  const lines = String(comment.body ?? "").replace(/\r\n/gu, "\n").split("\n").map((line) => line.trim());
  const refs = markedRefs(comment.body);
  const line = oneLine(lines.filter((one) => !MARKER_LINE.test(one) && !FOUND_BY.test(one)).join(" "));
  return refs.length > 0 && line !== "" ? { refs, text: line } : null;
}

// The corrections posted after the issue's split comment, which refinement did
// not see when it split the issue, so no issue it made covers them. An issue
// that was replaced and not split has no such point in its comments.
function leftAfterSplit(comments, number) {
  const at = comments.findIndex((comment) => wasSplit([comment]));
  return at < 0
    ? []
    : comments
        .slice(at + 1)
        .map(correctionOf)
        .filter(Boolean)
        .map((correction) => ({ ...correction, from: number }));
}

// ASSUMPTION: a repository has fewer than 500 open issues, as every repository
// this queue serves does.
function replacedIssues(run, repository, numbers) {
  const args = ["issue", "list", "--repo", repository, "--state", "open", "--limit", "500", "--json", "number,body"];
  const open = ghJson(run, args, `listing ${repository}'s open issues`).map((issue) => ({ ...issue, repository }));
  const { roots } = supersedesRecords(indexSnapshot({ repository, issues: open }));
  return numbers.filter((number) => rootsNaming(roots, number).length > 0);
}

// The open issues labelled pbi-housekeeping in `repository`, oldest first:
// `open` are those a run adds records to, and `held` are the split or replaced
// ones, each with the corrections left on it after its split (`moved`).
export function combinedIssues(run, repository) {
  const args = ["issue", "list", "--repo", repository, "--label", HOUSEKEEPING, "--state", "open", "--limit", "100"];
  const listed = ghJson(run, [...args, "--json", "number"], `listing ${repository}'s open ${HOUSEKEEPING} issues`);
  const numbers = listed.map(({ number }) => number).sort((a, b) => a - b);
  const comments = new Map(numbers.map((number) => [number, listComments(run, repository, number)]));
  const unsplit = numbers.filter((number) => !wasSplit(comments.get(number)));
  const replaced = unsplit.length === 0 ? [] : replacedIssues(run, repository, unsplit);
  const held = numbers.filter((number) => !unsplit.includes(number) || replaced.includes(number));
  return {
    open: numbers.filter((number) => !held.includes(number)),
    held: held.map((number) => ({ number, moved: leftAfterSplit(comments.get(number), number) })),
  };
}

// The open combined housekeeping issues in `repository` that a run adds
// records to, oldest first.
export const openHousekeeping = (run, repository) => combinedIssues(run, repository).open;

// What the deciding session reads for a repository whose combined issue
// queue.json does not name (a tool's): the issue to track records on, or null,
// and the ones it must not track on.
export function housekeepingSummary(run, repository) {
  const { open, held } = combinedIssues(run, repository);
  return { repository, open: open[0] ?? null, held: held.map(({ number }) => number) };
}
