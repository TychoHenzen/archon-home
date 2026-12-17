// #163: a rerun finds the follow-up that an earlier run filed by the mark in the
// follow-up's own body, whatever stopped the earlier run, so it files no second.
import assert from "node:assert/strict";
import { test } from "node:test";
import { followUpOf } from "./result-follow-up.mjs";
import { filingMark } from "./result-follow-up-mark.mjs";
import { FILED, ISSUE, ISSUE_BODY, MEASURED, WORDS } from "./testing/result-follow-up-bodies.mjs";
import { fakeGitHub } from "./testing/result-follow-up-github.mjs";
import { file, move } from "./testing/result-follow-up-run.mjs";

test("a note that cannot be posted leaves a follow-up that the rerun finds by its body, and posts the note", (t) => {
  const gh = fakeGitHub({ failing: ["note"] });
  assert.throws(() => move(t, gh), /commenting on #89 failed/u);
  assert.equal(gh.state.filed.length, 1, "the follow-up was filed before the note failed");
  assert.equal(gh.state.comments.length, 0);
  assert.equal(gh.state.issueBody, ISSUE_BODY, "the line stays until the follow-up is named and on the board");
  const healed = fakeGitHub();
  Object.assign(healed.state, { filed: gh.state.filed });
  assert.equal(move(t, healed).number, FILED);
  assert.equal(healed.state.filed.length, 1, "the rerun filed no second follow-up");
  assert.equal(healed.state.comments.length, 1, "the rerun posted the note the first run could not");
  assert.equal(healed.state.issueBody.includes(MEASURED), false);
  assert.equal(healed.state.pullBody.includes(MEASURED), false);
});

test("a filing that fails leaves nothing behind, and the rerun files the one follow-up", (t) => {
  const gh = fakeGitHub({ failing: ["create"] });
  assert.throws(() => move(t, gh), /filing the follow-up of #89 failed/u);
  assert.deepEqual([gh.state.filed, gh.state.comments, gh.state.edits], [[], [], []]);
  const healed = fakeGitHub();
  assert.equal(move(t, healed).number, FILED);
  assert.equal(healed.state.filed.length, 1);
});

test("the rerun finds a follow-up that the follow-up queue has since closed, and files no second one", (t) => {
  const first = fakeGitHub();
  file(t, first, { take: true, pull: null });
  const closed = fakeGitHub();
  Object.assign(closed.state, { filed: first.state.filed.map((item) => ({ ...item, state: "closed" })) });
  assert.equal(move(t, closed).number, FILED);
  assert.equal(closed.state.filed.length, 1);
});

test("a pull request or issue that only quotes the mark is no follow-up, so the move files its own", (t) => {
  const mark = filingMark({ issue: ISSUE, words: WORDS });
  const others = [
    { number: 150, body: `A pull request that quotes it\n\n${mark}`, pull_request: {} },
    { number: 140, body: `An issue that quotes only the mark:\n\n${mark}` },
  ];
  assert.equal(followUpOf(others[1].body), null, "the quoting issue reads as no follow-up");
  const gh = fakeGitHub({ others });
  assert.equal(move(t, gh).number, FILED);
  assert.equal(gh.state.filed.length, 1, "its own follow-up was filed");
});
