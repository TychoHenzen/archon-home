// The tester's `rerecord` quote (tdd-rerecord.mjs, archon-home #90).
// tdd-record.test.mjs replays the whole build on a stand-in checkout; these
// cases pin the quote check on its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rerecordVerdict } from "./tdd-rerecord.mjs";

// write-off #138's Request is a blockquote, and a quote may start
// mid-sentence or carry the issue's typographic quote marks.
const BODY = [
  "## Request",
  "",
  "> Layer 4 furnishes rooms from hand-built room kits",
  "> (galley, bunks).",
  "",
  "- [ ] Keeps: the same seed gives the “same” ship",
].join("\n");

const quoted = (words) => rerecordVerdict({ body: BODY, words, issue: 138 });

test("rerecordVerdict takes the issue's own words, three or more", () => {
  assert.deepEqual(quoted(""), { words: "" });
  assert.deepEqual(quoted(undefined), { words: "" });
  const copied = ' "rooms from hand-built room kits (galley,  bunks)."';
  assert.deepEqual(quoted(copied), {
    words: "rooms from hand-built room kits (galley, bunks).",
  });
  assert.deepEqual(quoted('The same seed gives the "same" ship'), {
    words: 'The same seed gives the "same" ship',
  });
});

test("rerecordVerdict refuses a short quote and one the issue lacks", () => {
  const short = quoted("room kits").wrong.detail;
  assert.match(short, /^`rerecord` quotes only "room kits"\. /u);
  assert.match(short, /Quote at least 3 words of #138/u);
  const lacking = quoted("adds a galley and a mess").wrong.detail;
  assert.match(lacking, /^`rerecord` quotes words that #138 does not hold: /u);
  assert.match(lacking, /"adds a galley and a mess"\. Copy the issue's own/u);
});

// The tester copies the Request exactly, as its role file says, and a
// blockquote puts a `>` at the start of every line of the copy.
const TWO_LINES = "## Request\n\n> Adds a galley\n> to every ship.\n";
const copy = (words) =>
  rerecordVerdict({ body: TWO_LINES, words, issue: 139 });

test("rerecordVerdict takes a copy that spans lines of a blockquote", () => {
  const joined = { words: "Adds a galley to every ship." };
  assert.deepEqual(copy("Adds a galley\n> to every ship."), joined);
  assert.deepEqual(copy("> Adds a galley\n> to every ship."), joined);
  assert.deepEqual(copy("Adds a galley\nto every ship."), joined);
});

test("rerecordVerdict counts no blockquote marker as a word", () => {
  assert.match(copy("a\n> galley").wrong.detail, /quotes only "a galley"\./u);
  assert.match(copy("> a galley").wrong.detail, /quotes only "a galley"\./u);
});
