// #163: a move that stops halfway is safe to run again, and one that cannot
// start files nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FILED, ISSUE_BODY, MEASURED } from "./testing/result-follow-up-bodies.mjs";
import { fakeGitHub } from "./testing/result-follow-up-github.mjs";
import { file, move } from "./testing/result-follow-up-run.mjs";

test("a second run for the same words files nothing twice and finishes what the first left", (t) => {
  const gh = fakeGitHub();
  const first = file(t, gh, { take: true, pull: null });
  gh.state.issueBody = ISSUE_BODY;
  const again = move(t, gh);
  assert.equal(again.number, first.number);
  assert.equal(gh.state.filed.length, 1, "one follow-up");
  assert.equal(gh.state.comments.length, 1, "one note");
  assert.equal(gh.state.issueBody.includes(MEASURED), false);
  assert.equal(gh.state.pullBody.includes(MEASURED), false);
  assert.equal(move(t, gh).issueLine, false, "the line is already gone");
  assert.equal(gh.state.filed.length, 1);
});

test("a move throws before it files anything when the checklist has no line with those words", (t) => {
  const gh = fakeGitHub({ issueBody: "## Acceptance criteria\n\n- [ ] E1: it works\n" });
  assert.throws(() => move(t, gh), /has 0 Measured lines that hold those words/u);
  assert.deepEqual(gh.state.filed, []);
  assert.deepEqual(gh.state.comments, []);
});

test("a move refuses two lines that hold the words, rather than guess which to take", (t) => {
  const twice = ISSUE_BODY.replace("## Out of scope", `- [ ] ${MEASURED}\n\n## Out of scope`);
  const gh = fakeGitHub({ issueBody: twice });
  assert.throws(() => move(t, gh), /has 2 Measured lines/u);
  assert.deepEqual(gh.state.filed, []);
});

test("a move with words shorter than the line's bound files nothing and leaves the line whole", (t) => {
  const gh = fakeGitHub();
  const shorter = "The next daily review over an evening with several working runs";
  assert.throws(() => move(t, gh, { words: shorter }), /has 1 Measured line\(s\) that say more than those words/u);
  assert.deepEqual(gh.state.filed, [], "no follow-up with the shorter bound");
  assert.deepEqual(gh.state.comments, []);
  assert.equal(gh.state.issueBody, ISSUE_BODY);
  assert.equal(gh.state.edits.length, 0, "no checklist lost its line");
});

test("a Project that cannot be read leaves the line on the checklist, and the rerun files no second follow-up", (t) => {
  const gh = fakeGitHub({ project: false });
  assert.throws(() => move(t, gh), /no single linked GitHub Project/u);
  assert.equal(gh.state.issueBody.includes(MEASURED), true, "the line stays until the follow-up is on the board");
  assert.equal(gh.state.pullBody.includes(MEASURED), true);
  const healed = fakeGitHub();
  Object.assign(healed.state, { comments: gh.state.comments, filed: gh.state.filed });
  assert.equal(move(t, healed).number, FILED);
  assert.equal(healed.state.filed.length, 1, "the rerun filed no second follow-up");
  assert.equal(healed.state.issueBody.includes(MEASURED), false);
});
