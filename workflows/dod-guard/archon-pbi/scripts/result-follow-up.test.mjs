import assert from "node:assert/strict";
import { test } from "node:test";
import { followUpOf, referenceOf } from "./result-follow-up.mjs";
import { COMMAND, followUpBody, LINE } from "./testing/follow-up-body.mjs";

test("Keeps: archon-home #121's body reads as a follow-up of #89 with its line and command", () => {
  const found = followUpOf(followUpBody());
  assert.deepEqual(found.follows, { repository: null, number: 89 });
  assert.equal(found.line, LINE);
  assert.equal(found.command, COMMAND);
});

test("a follow-up may follow an issue in another repository", () => {
  const found = followUpOf(followUpBody({ first: "Follow-up of TychoHenzen/write-off#141: the fix merged there." }));
  assert.deepEqual(found.follows, { repository: "TychoHenzen/write-off", number: 141 });
  assert.equal(referenceOf(found.follows), "TychoHenzen/write-off#141");
  assert.equal(referenceOf({ repository: null, number: 89 }), "#89");
});

test("a checked line and a CRLF body still read as a follow-up", () => {
  const body = followUpBody().replace("- [ ]", "- [x]").replaceAll("\n", "\r\n");
  assert.equal(followUpOf(body)?.follows.number, 89);
});

test("an ordinary issue is no follow-up", () => {
  assert.equal(followUpOf(""), null);
  assert.equal(followUpOf(undefined), null);
  assert.equal(followUpOf("## Request\n\nFix the daily review.\n\n## Acceptance criteria\n\n- [ ] E1: it works"), null);
});

test("a body that lacks the follow-up's name, its no-code statement, its line or its command is no follow-up", () => {
  assert.equal(followUpOf(followUpBody({ first: "This one comes after #89." })), null, "names no issue it follows");
  assert.equal(followUpOf(followUpBody({ notes: "- It stays open until a review shows it." })), null, "does not say it changes no code");
  assert.equal(followUpOf(followUpBody({ line: "Keeps: the daily review still runs: `node review.mjs collect`" })), null, "has no Measured line");
  assert.equal(followUpOf(followUpBody({ line: "Measured: no pick timeouts in the next review." })), null, "names no command");
});

test("a body with two Measured lines, or a line with two commands, is no follow-up", () => {
  const two = `${followUpBody()}\n- [ ] ${LINE}`;
  assert.equal(followUpOf(two), null);
  assert.equal(followUpOf(followUpBody({ line: "Measured: `node a.mjs` then `node b.mjs` show nothing." })), null);
});
