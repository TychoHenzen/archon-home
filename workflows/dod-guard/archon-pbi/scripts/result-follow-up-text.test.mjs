import assert from "node:assert/strict";
import { test } from "node:test";
import { followUpOf } from "./result-follow-up.mjs";
import { filedFor, movedNote } from "./result-follow-up-note.mjs";
import { followUpBody, followUpTitle, measuredLine, outOfScopeLine } from "./result-follow-up-text.mjs";
import { COMMAND, LINE, WHAT, WORDS } from "./testing/result-follow-up-bodies.mjs";

const PARTS = { what: WHAT, command: COMMAND, words: WORDS };

test("the Measured line has the refine command's form: what, the one command, the owner's bound", () => {
  assert.equal(measuredLine(PARTS), LINE);
});

test("the follow-up body reads back as a follow-up of the issue with that very line", () => {
  const body = followUpBody({ issue: 89, line: LINE });
  const read = followUpOf(body);
  assert.deepEqual(read.follows, { repository: null, number: 89 });
  assert.equal(read.line, LINE);
  assert.equal(read.command, COMMAND);
  assert.match(body, /^Follow-up of #89: /u);
  assert.match(body, /This issue changes no code\./u);
  assert.equal(followUpTitle({ issue: 89, what: WHAT }), `Follow-up of #89: ${WHAT}`);
  assert.ok(followUpTitle({ issue: 89, what: "x".repeat(300) }).length <= 120, "a long subject is clipped");
});

test("a line the follow-up queue could not read is refused instead of filed", () => {
  assert.throws(() => followUpBody({ issue: 89, line: "Measured: no command here" }), /does not read as a follow-up/u);
});

test("words, a command or a subject that would not read back as one are refused", () => {
  const refuse = (part, pattern) => assert.throws(() => measuredLine({ ...PARTS, ...part }), pattern);
  refuse({ command: "" }, /command is empty/u);
  refuse({ what: " " }, /what is empty/u);
  refuse({ command: "node a.mjs\nnode b.mjs" }, /command spans more than one line/u);
  refuse({ command: "node `a`.mjs" }, /command holds a backtick/u);
  refuse({ words: "Shows no `pick timeout` rows." }, /words holds a backtick/u);
  refuse({ words: "x".repeat(1300) }, /over the 1200 a comment can quote/u);
});

test("the note starts with a heading, quotes the words and says what happened to the line", () => {
  const took = movedNote({ issue: 89, number: 120, words: WORDS, took: true });
  assert.match(took, /^## Result moved to follow-up #120\n\n/u);
  assert.ok(took.includes(WORDS));
  assert.match(took, /off this issue's checklist and its pull request's/u);
  assert.match(movedNote({ issue: 89, number: 120, words: WORDS, took: false }), /spec carries no line for it/u);
});

test("a marker names the newest follow-up for its words, however the words are spaced", () => {
  const note = (number, words) => movedNote({ issue: 89, number, words, took: true });
  const respaced = ` ${WORDS.replaceAll(" ", "\n ")}\n`;
  assert.equal(filedFor(["hello", null, note(120, WORDS)], respaced), 120);
  assert.equal(filedFor([note(120, WORDS), note(130, WORDS)], WORDS), 130);
  assert.equal(filedFor([note(140, "Another result.")], WORDS), null, "a marker for other words is no match");
  assert.equal(filedFor([], WORDS), null);
});

test("the out-of-scope bullet names the follow-up in one line", () => {
  assert.equal(
    outOfScopeLine({ issue: 89, number: 120, what: "pick timeouts\nin the review" }),
    "- pick timeouts in the review: owned by follow-up #120, which changes no code and waits for #89 to close.",
  );
});
