// #135: what must keep working when a hold's reason reaches the retried
// stage. A hold comment stays short, a first quiet hold is released once and
// asks no one, a second stop keeps the issue held, and the owner's answer
// outranks the hold's reason (testing/retry-run.mjs, testing/retry-route.mjs).

import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBody } from "./answers.mjs";
import { followed } from "./pending.mjs";
import { fakeIssue, parksOn, post } from "./testing/fake-issue.mjs";
import { route } from "./testing/retry-route.mjs";
import {
  act,
  DIRECTION,
  ISSUE,
  release,
  repository,
  retried,
  retryNotes,
  scratch,
  STALE,
  stopped,
} from "./testing/retry-run.mjs";

test("Keeps: the hold comment is short, the note quotes the reason", (t) => {
  const words = Array.from({ length: 120 }, (_, at) => `step${at}`);
  const reason = `Merge main first. ${words.join(" ")} Then rerun the check.`;
  const hub = fakeIssue();
  act(hub, stopped(t, "next-ticket", reason));
  const [park] = parksOn(hub);
  assert.ok(park.blocked.length < 500, `${park.blocked.length} characters`);
  assert.ok(!park.blocked.includes("Then rerun the check."));
  release(hub);
  assert.ok(retryNotes(hub)[0].body.includes(reason));
  const first = route(hub, scratch(t), "build");
  assert.equal(first.note, `${STALE} The hold's reason: ${reason}`);
});

test("Keeps: a first quiet hold is released once, a second stays held", (t) => {
  const hub = retried(t, "next-ticket");
  assert.deepEqual(parksOn(hub), [], "the first hold came off");
  assert.deepEqual(hub.asked, [], "no question was put to the owner");

  const first = route(hub, scratch(t), "build");
  assert.equal(followed(repository, first, hub.gh), "");
  assert.match(retryNotes(hub)[0].body, /<!-- pbi-retry state=used -->/u);

  const again = act(hub, stopped(t, "next-ticket"));
  assert.deepEqual([again.parked, again.asked], [true, false]);
  const [park] = parksOn(hub);
  assert.match(park.blocked, /^The workflow stopped trying this issue/u);
  const swept = release(hub);
  assert.deepEqual([swept.stuck, swept.retried], [[ISSUE], []]);
  assert.deepEqual(hub.asked, []);
  assert.equal(parksOn(hub).length, 1, "the issue stays held");
});

test("Keeps: the owner's answer comes before the hold's reason", (t) => {
  const hub = retried(t, "next-ticket");
  post(hub, answerBody("Keep the old parser?", "No, drop it."));
  const first = route(hub, scratch(t), "build");
  const asked = "The workflow asked the owner: Keep the old parser? ";
  const answered = "The owner answered: No, drop it. ";
  assert.equal(first.note, `${asked}${answered}${DIRECTION}`);
  assert.ok(first.answer > 0 && first.retry_note > 0);
  assert.equal(followed(repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t), "build").note, "");
});
