// #163 E2: a build that reaches an after-merge Measured line moves it to a
// follow-up, off the issue's checklist and the pull request's, so the pull
// request can merge and the owner is asked nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { followUpOf } from "./result-follow-up.mjs";
import { ISSUE_BODY, LINE, MEASURED, OUT_OF_SCOPE, WHAT } from "./testing/result-follow-up-bodies.mjs";
import { fakeGitHub } from "./testing/result-follow-up-github.mjs";
import { criteria, move, texts } from "./testing/result-follow-up-run.mjs";

test("E2: the line moves word for word, and the pull request's checklist matches the issue's and is ticked", (t) => {
  const gh = fakeGitHub();
  const found = move(t, gh);
  assert.deepEqual([found.issueLine, found.pullLine], [true, true]);
  assert.equal(followUpOf(gh.state.filed[0].body).line, LINE, "the line moved word for word");
  assert.deepEqual(texts(gh.state.issueBody), [
    "E1: A queue's issue pick that runs out of its limit ends its tick as busy.",
    "Keeps: a pick that finishes in time still ends its tick as before.",
  ]);
  // What dod-guard's merge check asks: each of the issue's lines is on the
  // pull request, with the same text, and ticked.
  const shown = criteria(gh.state.pullBody);
  assert.deepEqual(shown.map((entry) => entry.text), texts(gh.state.issueBody));
  assert.ok(shown.every((entry) => entry.checked), "every remaining line is ticked");
  assert.equal(gh.state.issueBody.includes(MEASURED), false);
  assert.equal(gh.state.pullBody.includes(MEASURED), false);
});

test("E2: the issue's out-of-scope list and a comment on it name the follow-up, which sits in Backlog", (t) => {
  const gh = fakeGitHub();
  move(t, gh);
  const bullet = `- ${WHAT}: owned by follow-up #200, which changes no code and waits for #89 to close.`;
  assert.ok(gh.state.issueBody.endsWith(`## Out of scope\n\n${OUT_OF_SCOPE}\n${bullet}\n`), gh.state.issueBody);
  assert.equal(gh.state.comments.length, 1);
  assert.match(gh.state.comments[0].body, /^## Result moved to follow-up #200\n/u);
  assert.match(gh.state.comments[0].body, /off this issue's checklist and its pull request's/u);
  assert.deepEqual(gh.state.statuses, [{ status: "Backlog", item: "77" }]);
});

test("E2: the rest of the pull request body and of the issue body stays as it was", (t) => {
  const gh = fakeGitHub();
  const before = { issue: gh.state.issueBody, pull: gh.state.pullBody };
  const found = move(t, gh);
  const gone = `- [ ] ${MEASURED}\n`;
  const kept = `${OUT_OF_SCOPE}\n`;
  assert.equal(gh.state.pullBody, before.pull.replace(gone, ""));
  assert.equal(gh.state.issueBody, before.issue.replace(gone, "").replace(kept, `${kept}${found.outOfScope}\n`));
});

test("E2: with no pull request yet, only the issue is edited, and the pull request opens from it", (t) => {
  const gh = fakeGitHub({ pullBody: null });
  const found = move(t, gh, { pull: null });
  assert.equal(found.pullLine, false);
  assert.deepEqual(gh.state.edits, ["issue"]);
});

test("E2: a body with CRLF line endings keeps them", (t) => {
  const gh = fakeGitHub({ issueBody: ISSUE_BODY.replaceAll("\n", "\r\n") });
  move(t, gh, { pull: null });
  assert.ok(gh.state.issueBody.includes("\r\n"));
  assert.equal(gh.state.issueBody.replace(/\r\n/gu, "").includes("\n"), false, "no bare LF among the CRLFs");
  assert.equal(gh.state.issueBody.includes(MEASURED), false);
});
