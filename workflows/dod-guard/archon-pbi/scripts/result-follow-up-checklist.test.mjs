import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { itemsHolding, withOutOfScope, withoutLine } from "./result-follow-up-checklist.mjs";
import { WORDS } from "./testing/result-follow-up-bodies.mjs";

const { acceptanceCriteria } = await importDodGuard("lib", "acceptance-criteria.mjs");
const texts = (body) => acceptanceCriteria(body).map((item) => item.text);

const WRAPPED = `Measured: ${WORDS}\n  and a wrapped second line\n  and a third after a blank line`;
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
  const held = itemsHolding(BODY, WORDS);
  assert.equal(held.length, 1, "the copy in the fenced example is no item");
  assert.equal(held[0].text, WRAPPED);
  assert.ok(texts(BODY).includes(WRAPPED), "dod-guard reads the same text");
});

test("taking the line off drops its wrapped lines and nothing else, and reads back as the checklist without it", () => {
  const { body, text } = withoutLine(BODY, WORDS);
  assert.equal(text, WRAPPED);
  assert.deepEqual(texts(body), ["E1: first", "Keeps: last"]);
  assert.ok(body.includes("```md\n## Acceptance criteria\n- [ ] Measured:"), "the fenced example is untouched");
  assert.deepEqual(withoutLine(body, WORDS), { body, text: null }, "a second pass finds nothing");
});

test("two lines that hold the words are refused, and a body with no checklist has none", () => {
  const twice = BODY.replace("- [ ] Keeps: last", `- [ ] Measured: ${WORDS} Again.\n- [ ] Keeps: last`);
  assert.throws(() => withoutLine(twice, WORDS), /2 Measured lines hold those words/u);
  assert.deepEqual(itemsHolding("## Request\n\nNothing.\n", WORDS), []);
});

test("taking the line off a body with CRLF endings leaves only CRLF endings", () => {
  const { body } = withoutLine(BODY.replaceAll("\n", "\r\n"), WORDS);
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
