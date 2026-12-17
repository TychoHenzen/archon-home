import assert from "node:assert/strict";
import { test } from "node:test";
import { followUpOf } from "./result-follow-up.mjs";
import { filingMark, holdsMark, noteMark } from "./result-follow-up-mark.mjs";
import { isNoted, movedNote } from "./result-follow-up-note.mjs";
import { followUpBody, followUpTitle, measuredLine, outOfScopeLine } from "./result-follow-up-text.mjs";
import { COMMAND, LINE, WHAT, WORDS } from "./testing/result-follow-up-bodies.mjs";

const PARTS = { what: WHAT, command: COMMAND, words: WORDS };
const MARK = filingMark({ issue: 89, words: WORDS });

test("the Measured line has the refine command's form: what, the one command, the owner's bound", () => {
  assert.equal(measuredLine(PARTS), LINE);
});

test("the follow-up body reads back as a follow-up of the issue with that very line", () => {
  const body = followUpBody({ issue: 89, line: LINE, mark: MARK });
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
  const bad = { issue: 89, line: "Measured: no command here", mark: MARK };
  assert.throws(() => followUpBody(bad), /does not read as a follow-up/u);
});

test("the follow-up's own body ends in the mark that a rerun finds it by, and the note's mark differs", () => {
  const body = followUpBody({ issue: 89, line: LINE, mark: MARK });
  assert.ok(body.endsWith(`\n\n${MARK}`), "the mark is the body's last line");
  assert.match(MARK, /^<!-- pbi-result-follow-up of=#89 words=[0-9a-f]{12} -->$/u);
  assert.notEqual(noteMark({ number: 89, words: WORDS }), MARK, "a note is no follow-up");
  assert.equal(holdsMark(body, MARK), true);
  assert.equal(holdsMark(null, MARK), false);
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

test("a note's mark names its follow-up and words, however the words are spaced", () => {
  const note = (number, words) => movedNote({ issue: 89, number, words, took: true });
  const respaced = ` ${WORDS.replaceAll(" ", "\n ")}\n`;
  assert.equal(isNoted(["hello", null, note(120, WORDS)], { number: 120, words: respaced }), true);
  assert.equal(isNoted([note(140, "Another result.")], { number: 140, words: WORDS }), false, "other words");
  assert.equal(isNoted([note(120, WORDS)], { number: 12, words: WORDS }), false, "another follow-up");
  assert.equal(isNoted([], { number: 120, words: WORDS }), false);
});

test("the filing mark holds the issue and the words' key, however the words are spaced", () => {
  const respaced = ` ${WORDS.replaceAll(" ", "\n ")}\n`;
  assert.equal(filingMark({ issue: 89, words: respaced }), MARK);
  assert.notEqual(filingMark({ issue: 8, words: WORDS }), MARK);
  assert.notEqual(filingMark({ issue: 89, words: "Another result." }), MARK);
  assert.equal(holdsMark(`x ${MARK} y`, filingMark({ issue: 8, words: WORDS })), false, "#8 is not #89");
});

test("the out-of-scope bullet names the follow-up in one line", () => {
  assert.equal(
    outOfScopeLine({ issue: 89, number: 120, what: "pick timeouts\nin the review" }),
    "- pick timeouts in the review: owned by follow-up #120, which changes no code and waits for #89 to close.",
  );
});
