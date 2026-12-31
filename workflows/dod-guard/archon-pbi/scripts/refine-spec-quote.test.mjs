import assert from "node:assert/strict";
import { test } from "node:test";
import { requestQuoteOf } from "./refine-spec-quote.mjs";

test("a plain issue keeps the original whole-body quote rule without duplicating source in the artifact", () => {
  assert.equal(requestQuoteOf("one\n\ntwo"), null);
});

test("an explicit Request in a long preseeded body is quoted once, not as the whole body", () => {
  const evidence = "Evidence. ".repeat(680);
  const source = `## Request\n\nKeep every graph link.\n\n## Evidence\n\n${evidence}` +
    "\n\n## Acceptance\n\n- [ ] Keep links.";
  assert.ok(source.length > 6500);
  assert.equal(requestQuoteOf(source), "## Request\n\n> Keep every graph link.");
  assert.ok(!requestQuoteOf(source).includes(evidence));
  assert.ok(source.includes(evidence));
});

test("an existing quoted Request remains byte-identical after CRLF normalization", () => {
  const quote = "## Request\n\n> one\n> \n> two";
  assert.equal(requestQuoteOf(`${quote}\n\n## Goal\n\nGoal.`.replaceAll("\n", "\r\n")), quote);
});

test("discovery markers outside the explicit Request stay in its prepared quote", () => {
  const source = "## Request\n\nFix it.\n\n## Evidence\n\n<!-- pbi-discovery 1/2/3 -->";
  assert.equal(requestQuoteOf(source), "## Request\n\n> Fix it.\n> \n> <!-- pbi-discovery 1/2/3 -->");
});
