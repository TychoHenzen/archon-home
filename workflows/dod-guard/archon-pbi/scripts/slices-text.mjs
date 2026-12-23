// The texts a split writes (slices-file.mjs): each slice's body, the record
// that makes it replace the original, and the comment on the original.
import { createHash } from "node:crypto";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { plainText } from "./slices-lines.mjs";
import { sectionOf } from "./spec-body.mjs";
import { specKind } from "./spec.mjs";
import { SPLIT } from "./split-state.mjs";

const { recordPrefix } = await importDodGuard("lib", "comment-record.mjs");
const { supersedesRecords } = await importDodGuard("lib", "supersedes-record.mjs");
const { indexSnapshot } = await importDodGuard("lib", "closure-index.mjs");

const MARK = /^<!-- pbi-slice-unreleased of=#(\d+) key=([0-9a-f]+) -->$/mu;
const RECORD = /(### supersedes\s+```json\n)([\s\S]*?)(\n```)/u;

// A slice carries this mark from its filing until the whole split stands, so
// a marked issue is always the leftover of a split that stopped halfway.
export function unreleased(body) {
  const [, of, key] = MARK.exec(plainText(body)) ?? [];
  return key === undefined ? null : { of: Number(of), key };
}

// What a slice waits for is part of its key, because a leftover keeps the
// links it was filed with.
export const keyOf = ({ title, body, needs = [] }) =>
  createHash("sha1").update(`${title}\n${needs.join()}\n${body}`).digest("hex").slice(0, 12);

export const marked = ({ of, ...slice }) =>
  `${slice.body}\n\n<!-- pbi-slice-unreleased of=#${of} key=${keyOf(slice)} -->`;

const quoted = (lines) => lines.map((line) => `> ${line}`.trimEnd()).join("\n");

// The original's words, as the slice's `## Request`: a spec's own quote as it
// stands, or the whole body of an issue no refinement has read yet.
export const wholeRequest = (body) =>
  specKind(body) === null
    ? `## Request\n\n${quoted(plainText(body).trim().split("\n"))}`
    : sectionOf(body, "## Request");

// The request cut to `lines`, for an original too long to quote whole.
export const partRequest = (issue, lines) =>
  `## Request\n\nThe lines of #${issue} that this issue delivers, word for word:\n\n${quoted(lines)}`;

// The slice's body with the request put under its first line, the spec marker.
export function withRequest(body, request) {
  const [first, ...rest] = plainText(body).trim().split("\n");
  return [first, "", request, "", rest.join("\n").trim()].join("\n");
}

// The issues the body's supersedes record names.
export function replacedBy(body, repository) {
  const issue = { number: 1, repository, state: "open", body, comments: [], children: [], blockedBy: [], parent: null };
  const index = indexSnapshot({ repository, items: [], issues: [issue], pullRequests: [], branches: [] });
  const { roots, errors } = supersedesRecords(index);
  if (errors.length > 0) {
    throw new Error(`its supersedes record cannot be read: ${errors[0].reasons.join("; ")}`);
  }
  return roots.get(1) ?? [];
}

const recordOf = (numbers) => `### supersedes\n\n\`\`\`json\n${JSON.stringify(numbers)}\n\`\`\``;

// The body without its mark, with a supersedes record that names `numbers`
// beside whatever it named before.
export function released(body, repository, numbers) {
  const text = plainText(body).replace(MARK, "").trimEnd();
  const all = [...new Set([...replacedBy(text, repository), ...numbers])];
  if (RECORD.test(text)) {
    return text.replace(RECORD, (_, open, _old, close) => `${open}${JSON.stringify(all)}${close}`);
  }
  const heading = sectionOf(text, "## Implementation notes") === "" ? "## Implementation notes\n\n" : "";
  return `${text}\n\n${heading}${recordOf(all)}`;
}

const effortOf = (labels) => labels.find((label) => label.startsWith("Effort ")) ?? "";

function sliceLine({ number, title, gives, labels, needs }, numbers) {
  const waits = needs.length > 0 ? ` It waits for ${needs.map((key) => `#${numbers.get(key)}`).join(" and ")}.` : "";
  return `- #${number} ${title}. ${gives} ${effortOf(labels)}.${waits}`;
}

// The line that names the older issues the slices replace with the original.
// finish reads it back, since a stopped run leaves only the comment.
const ALSO = "They also replace: ";
export function alsoReplaced(comment) {
  const line =
    plainText(comment)
      .split("\n")
      .find((one) => one.startsWith(ALSO)) ?? "";
  return [...line.matchAll(/#(\d+)/gu)].map(([, number]) => Number(number));
}

// The comment on the original. Its marker is what every queue reads as "this
// issue was split" (epic.mjs wasSplit), and its list is what finish reads.
export function splitText({ slices, whole, dropped = [], replaces = [] }) {
  const numbers = new Map(slices.map(({ key, number }) => [key, number]));
  const together = whole.slice
    ? `#${numbers.get(whole.slice)} is built last and shows that the parts work together: ${whole.criterion}`
    : `No issue has to join the parts: ${whole.none}`;
  return [
    recordPrefix(SPLIT),
    "",
    "This issue asks for several things that can each be delivered alone, so each one is now an issue of its own:",
    "",
    ...slices.map((slice) => sliceLine(slice, numbers)),
    "",
    together,
    ...dropped.map(({ why }) => `\nLeft out: ${why}`),
    ...(replaces.length > 0 ? [`\n${ALSO}${replaces.map((number) => `#${number}`).join(", ")}`] : []),
    "",
    "Each new issue is refined on its own before its build starts, and any question it carries comes to you then. " +
      "This issue closes once all of them are delivered.",
  ].join("\n");
}
