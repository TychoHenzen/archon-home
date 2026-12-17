// #163 Keeps: no stage loosens or drops a result the request states, and a
// line that is not the after-merge result stays where it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { followUpOf } from "./result-follow-up.mjs";
import { COMMAND, MEASURED, WHAT, WORDS } from "./testing/result-follow-up-bodies.mjs";
import { fakeGitHub } from "./testing/result-follow-up-github.mjs";
import { move, texts } from "./testing/result-follow-up-run.mjs";

test("Keeps: no stage loosens a result the request states: the follow-up carries the words exactly", (t) => {
  const awkward = 'Over "several" working runs the next review shows 0 pick timeouts (not 1) - and under 5% skipped; done.';
  const gh = fakeGitHub({ issueBody: `## Acceptance criteria\n\n- [ ] Measured: ${awkward}\n` });
  move(t, gh, { words: awkward, pull: null });
  assert.equal(followUpOf(gh.state.filed[0].body).line, `Measured: ${WHAT}, by \`${COMMAND}\`: ${awkward}`);
  assert.ok(gh.state.comments[0].body.includes(awkward));
  assert.deepEqual(texts(gh.state.issueBody), []);
});

test("Keeps: a line that only shares a word with the owner's words, or that is not a Measured line, stays", (t) => {
  const lines = [`E1: ${WORDS}`, "Measured: the build prints 0 warnings.", MEASURED];
  const checklist = lines.map((line) => `- [ ] ${line}`).join("\n");
  const gh = fakeGitHub({ issueBody: `## Acceptance criteria\n\n${checklist}\n` });
  move(t, gh, { pull: null });
  assert.deepEqual(texts(gh.state.issueBody), lines.slice(0, 2));
});

test("Keeps: words that would not read back as one are refused before anything is filed", (t) => {
  const gh = fakeGitHub();
  assert.throws(() => move(t, gh, { words: "Shows no `pick timeout` rows." }), /words holds a backtick/u);
  assert.throws(() => move(t, gh, { command: "" }), /command is empty/u);
  assert.deepEqual(gh.state.filed, []);
  assert.deepEqual(gh.state.comments, []);
  assert.equal(gh.state.issueBody.includes(MEASURED), true, "the line stays on the checklist");
});
