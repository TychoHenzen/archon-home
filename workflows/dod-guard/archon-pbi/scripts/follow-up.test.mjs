// A wait with a follow-up, from the resolver's answer to the next run's
// steps (testing/follow-up-run.mjs). The act node holds #44 until #54 closes
// and keeps the resolver's follow-up beside the hold; the build queue's
// reask, or the owner by hand, releases the hold; and the next run's route
// hands the follow-up to its first step on #44, once.

import assert from "node:assert/strict";
import { test } from "node:test";
import { awaitedOf } from "./parks.mjs";
import { followed } from "./pending.mjs";
import { fakeIssue, parksOn } from "./testing/fake-issue.mjs";
import {
  FOLLOW_UP,
  REASON,
  STALE,
  act,
  followUps,
  release,
  repository,
  route,
  scratch,
  stopped,
} from "./testing/follow-up-run.mjs";

const DIRECTION = `${STALE} The follow-up: ${FOLLOW_UP}`;

test("E1: the first step after #54 closes gets the follow-up, once", (t) => {
  const hub = fakeIssue();
  const { parked, waits_on: on, problem } = act(hub, stopped(t));
  assert.deepEqual([parked, on, problem], [true, "#54", ""]);
  const [park] = parksOn(hub);
  const said = "the hold says only what #44 waits for";
  const awaited = { on: "#54", reason: REASON };
  assert.deepEqual(awaitedOf(park.blocked), awaited, said);
  const own = "the owner reads the follow-up in a comment of its own";
  assert.equal(followUps(hub).length, 1, own);

  const kept = "the hold stays while #54 is open";
  assert.deepEqual(release(hub).waiting, [44], kept);
  hub.deps.isOpen = () => false;
  const off = "the hold comes off once #54 closes";
  assert.deepEqual(release(hub).unparked, [44], off);
  assert.deepEqual(parksOn(hub), []);

  const run = scratch(t);
  const first = route(hub, run);
  assert.equal(first.action, "next-ticket");
  assert.equal(first.note, DIRECTION);
  const used = "settle marks it used once the step is recorded";
  assert.equal(followed(repository, first, hub.gh), "", used);
  const second = route(hub, run);
  const after = [second.action, second.note, second.follow_up];
  assert.deepEqual(after, ["next-ticket", "", 0]);
  const stays = "the follow-up stays on the issue for the owner to read";
  assert.equal(followUps(hub).length, 1, stays);
});

test("E2: the follow-up says it was written before #54 closed", (t) => {
  const hub = fakeIssue();
  act(hub, stopped(t));
  hub.deps.isOpen = () => false;
  release(hub);
  const { note } = route(hub, scratch(t));
  assert.ok(note.startsWith("The workflow wrote this follow-up while #44"));
  assert.match(note, /Check each part against GitHub first/u);
  assert.equal(note, DIRECTION);
});

test("E3: a hold comment deleted by hand keeps the follow-up", (t) => {
  const hub = fakeIssue();
  act(hub, stopped(t));
  hub.deps.park({ action: "unpark" });
  const gone = "the owner deleted the hold comment while #54 is still open";
  assert.deepEqual(parksOn(hub), [], gone);
  const swept = release(hub);
  const none = "reask has no hold left to release";
  assert.deepEqual([swept.waiting, swept.unparked], [[], []], none);
  const first = route(hub, scratch(t));
  assert.equal(first.action, "next-ticket");
  assert.equal(first.note, DIRECTION);
});
