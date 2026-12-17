// A `Keeps:` acceptance line whose whole claim is that one comment stays on
// the issue (#181), such as the upkeep queue's `## Dependabot alerts` comment,
// and what a read of the issue's comments says about it. No test can show that
// a comment is still on GitHub, so submit proves such a line from this read.
import { TRUSTED_AUTHORS } from "./discoveries.mjs";

const MARKER = /<!--\s*([^>]*?)\s*-->/gu;
const SHOWN = 6;

const unique = (items) => [...new Set(items)];

// The one shape of line that a read can prove: the heading in backticks, then
// "comment", then a stay verb, as in "Keeps: the `## X` comment on this issue
// stays in place", with only a "because" reason after it. An actor, a condition
// or a code span says what something does, which only a test can show.
const SHAPE = new RegExp(
  [
    "^Keeps:\\s+(?:the\\s+)?`(## [^`]+)`\\s+comment(?:\\s+on\\s+this\\s+issue)?",
    "\\s+(?:stays?|remains?|is kept)(?:\\s+in\\s+place)?",
    "(?:,?\\s+because\\s+[^`]+)?\\.?\\s*$",
  ].join(""),
  "iu",
);

// The heading of the comment that the line says stays, or "" when the line
// says anything else.
export function headingOf(line) {
  return SHAPE.exec(line)?.[1] ?? "";
}

// The numbers the line names with a #, such as the alerts it says are tracked.
const numbersIn = (line) => unique([...line.matchAll(/(?<!\w)#(\d+)/gu)].map(([, number]) => number));

// Whether the comment carries the number as `#n` or as a marker ending in it.
const holds = (body, number) => new RegExp(`(?<!\\w)#${number}(?!\\d)|:${number}\\s*-->`, "u").test(body);

const firstLine = (body) => String(body ?? "").split(/\r?\n/u).find((text) => text.trim() !== "") ?? "";

// Only the owner and collaborators count, as for the queue that reads the
// comment: a stranger's comment is no proof that the queue's comment stays.
const trusted = (comment) => TRUSTED_AUTHORS.has(comment?.author_association);

// The marker comments of the body, as the text between their delimiters, so
// the sentence shows them in the draft, where a raw comment would be hidden.
function heldBy(body) {
  const markers = unique([...body.matchAll(MARKER)].map(([, text]) => `\`${text}\``));
  const more = markers.length - SHOWN;
  const listed = `${markers.slice(0, SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  return markers.length > 0 ? `the markers ${listed}` : `${body.length} characters of text`;
}

// One sentence that names the comment that was read and what it held.
function evidenceOf({ comment, heading, wanted, head }) {
  const covers = wanted.length > 0 ? `, which cover ${wanted.map((n) => `#${n}`).join(", ")}` : "";
  const where = `${comment.html_url}, posted ${comment.created_at} by ${comment.user?.login}`;
  const read = `Read from GitHub with the branch at ${head}: comment ${comment.id} (${where})`;
  return `${read} starts "${heading}" and holds ${heldBy(comment.body)}${covers}.`;
}

function missing({ named, heading, wanted }) {
  if (named.length === 0) {
    return `no comment from the repository's owner or a collaborator starts with "${heading}"`;
  }
  const lacking = wanted.filter((number) => !holds(named[0].body, number)).map((number) => `#${number}`);
  return `comment ${named[0].id} starts with "${heading}" but holds nothing for ${lacking.join(", ")}`;
}

// What the issue's comments say about one `Keeps:` line that headingOf reads:
// { proved: true, evidence } when a comment of the owner or a collaborator
// starts with the heading and holds every number the line names, otherwise
// { proved: false, reason } that says what is missing.
export function readBack({ comments, line, head }) {
  const heading = headingOf(line);
  const wanted = numbersIn(line);
  const named = comments.filter((comment) => trusted(comment) && firstLine(comment.body).trim() === heading);
  const comment = named.find(({ body }) => wanted.every((number) => holds(body, number)));
  if (comment === undefined) {
    return { proved: false, reason: missing({ named, heading, wanted }) };
  }
  return { proved: true, evidence: evidenceOf({ comment, heading, wanted, head }) };
}
