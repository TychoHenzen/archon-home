// #157: a step that reads every direction shows the owner's answer before the
// follow-up and before the reason of a released hold (the Trying again note).

import assert from "node:assert/strict";
import { test } from "node:test";
import { noteOf } from "./pending.mjs";

const answer = { id: 3, note: "The owner answered: Merge once the README names the flag." };
const followUp = { id: 4, note: "The workflow wrote: #44 comes first." };
const retry = { id: 5, note: "The hold was released to try again: the check was flaky." };

test("the owner's answer comes before the follow-up and the hold's reason", () => {
  const noted = noteOf({ answer, followUp, retry }, "Own direction.");
  const at = (text) => noted.note.indexOf(text);
  assert.equal(at(answer.note), 0, noted.note);
  assert.ok(at(answer.note) < at(followUp.note), noted.note);
  assert.ok(at(followUp.note) < at(retry.note), noted.note);
  assert.ok(at(retry.note) < at("Own direction."), noted.note);
  assert.deepEqual([noted.answer, noted.follow_up, noted.retry_note], [3, 4, 5]);
});

test("the answer still leads when only the hold's reason waits beside it", () => {
  const noted = noteOf({ answer, retry }, "");
  assert.equal(noted.note, `${answer.note} ${retry.note}`);
});
