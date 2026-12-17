import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { itemsHolding, itemsMentioning, withoutLine } from "./result-follow-up-checklist.mjs";
import { withOutOfScope } from "./result-follow-up-section.mjs";
import { COMMAND, WHAT, WORDS } from "./testing/result-follow-up-bodies.mjs";

const { acceptanceCriteria } = await importDodGuard("lib", "acceptance-criteria.mjs");
const texts = (body) => acceptanceCriteria(body).map((item) => item.text);

const WRAPPED = `Measured: ${WORDS}\n  and a wrapped second line\n  and a third after a blank line`;
// The wrapped line's whole bound, which is what a session passes for it.
const WRAPPED_WORDS = `${WORDS} and a wrapped second line and a third after a blank line`;
const BODY = [
  "## Acceptance criteria",
  "",
  "- [ ] E1: first",
  `- [x] Measured: ${WORDS}`,
  "  and a wrapped second line",
  "",
  "  and a third after a blank line",
  "- [ ] Keeps: last",
  "",
  "```md",
  "## Acceptance criteria",
  `- [ ] Measured: ${WORDS}`,
  "```",
  "",
  "## Out of scope",
  "",
  "- Nothing else.",
  "",
].join("\n");

test("the items it reads are the items dod-guard's merge check reads, wrapped lines and fences included", () => {
  const held = itemsHolding(BODY, WRAPPED_WORDS);
  assert.equal(held.length, 1, "the copy in the fenced example is no item");
  assert.equal(held[0].text, WRAPPED);
  assert.ok(texts(BODY).includes(WRAPPED), "dod-guard reads the same text");
});

test("taking the line off drops its wrapped lines and nothing else, and reads back as the checklist without it", () => {
  const { body, text } = withoutLine(BODY, WRAPPED_WORDS);
  assert.equal(text, WRAPPED);
  assert.deepEqual(texts(body), ["E1: first", "Keeps: last"]);
  assert.ok(body.includes("```md\n## Acceptance criteria\n- [ ] Measured:"), "the fenced example is untouched");
  assert.deepEqual(withoutLine(body, WRAPPED_WORDS), { body, text: null }, "a second pass finds nothing");
});

test("two lines that hold the words are refused, and a body with no checklist has none", () => {
  const twice = BODY.replace("- [ ] Keeps: last", `- [ ] Measured: ${WRAPPED_WORDS}\n- [ ] Keeps: last`);
  assert.throws(() => withoutLine(twice, WRAPPED_WORDS), /2 Measured lines hold those words/u);
  assert.deepEqual(itemsHolding("## Request\n\nNothing.\n", WORDS), []);
});

const HEAD = `- [ ] E1: first\n`;
const LONGER = `${WORDS} Again, over a week.`;

test("a line whose bound is longer than the words is no match, so a shortened bound takes no line", () => {
  const body = `## Acceptance criteria\n\n${HEAD}- [ ] Measured: ${LONGER}\n`;
  assert.deepEqual(itemsHolding(body, WORDS), [], "the words are only the start of the bound");
  assert.deepEqual(withoutLine(body, WORDS), { body, text: null }, "the line stays on the checklist");
  assert.equal(itemsMentioning(body, WORDS).length, 1, "but it is named as a line that says more");
  assert.equal(itemsHolding(body, LONGER).length, 1, "the whole bound matches");
});

test("words that are only the end of a longer bound are no match either", () => {
  const body = `## Acceptance criteria\n\n${HEAD}- [ ] Measured: Over a week, ${WORDS}\n`;
  assert.deepEqual(itemsHolding(body, WORDS), []);
  assert.equal(itemsMentioning(body, WORDS).length, 1);
});

test("a line that names its command holds the bound that follows the command, and nothing shorter", () => {
  const line = `Measured: ${WHAT}, by \`${COMMAND}\`: ${WORDS}`;
  const body = `## Acceptance criteria\n\n${HEAD}- [ ] ${line}\n`;
  assert.equal(itemsHolding(body, WORDS).length, 1);
  assert.equal(withoutLine(body, WORDS).text, line);
  assert.deepEqual(itemsHolding(body, "The next daily review over an evening"), []);
});

test("taking the line off a body with CRLF endings leaves only CRLF endings", () => {
  const { body } = withoutLine(BODY.replaceAll("\n", "\r\n"), WRAPPED_WORDS);
  assert.equal(body.replace(/\r\n/gu, "").includes("\n"), false);
  assert.ok(body.includes("```md\r\n## Acceptance criteria\r\n- [ ] Measured:"), "the fenced example is untouched");
});

test("the bullet goes last in an out-of-scope list", () => {
  assert.match(withOutOfScope(BODY, "- new bullet"), /## Out of scope\n\n- Nothing else\.\n- new bullet\n$/u);
  const middle = "## Out of scope\n\n- a\n\n## Implementation notes\n\nn\n";
  assert.equal(withOutOfScope(middle, "- b"), "## Out of scope\n\n- a\n- b\n\n## Implementation notes\n\nn\n");
});

test("a body with no out-of-scope list gets one before the implementation notes, or at the end", () => {
  const notes = "## Goal\n\nx\n\n## Implementation notes\n\n### supersedes\n";
  assert.equal(
    withOutOfScope(notes, "- b"),
    "## Goal\n\nx\n\n## Out of scope\n\n- b\n\n## Implementation notes\n\n### supersedes\n",
  );
  assert.equal(withOutOfScope("## Goal\n\nx\n\n\n", "- b"), "## Goal\n\nx\n\n## Out of scope\n\n- b");
});
