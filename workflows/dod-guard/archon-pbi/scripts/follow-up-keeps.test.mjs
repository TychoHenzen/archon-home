// What a wait with a follow-up keeps working (testing/follow-up-run.mjs): it
// asks no one and uses up no send-back, an answer from the owner still comes
// first, a send-back within the run behaves as before, and a wait the
// workflow refuses still hands the follow-up to the next run.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answerBody } from "./answers.mjs";
import { markFollowed } from "./pbi-route.mjs";
import { followed } from "./pending.mjs";
import { REROUTE_FILE, reroutesLeft } from "./resolve.mjs";
import { fakeIssue, parksOn, post } from "./testing/fake-issue.mjs";
import * as wait from "./testing/follow-up-run.mjs";

const { FOLLOW_UP, act, followUps, release, route, scratch, stopped } = wait;

test("a wait asks no one and uses up no send-back, follow-up or not", (t) => {
  for (const note of [FOLLOW_UP, ""]) {
    const hub = fakeIssue();
    const dir = stopped(t, { note });
    const acted = act(hub, dir);
    const took = [acted.parked, acted.asked, acted.rerouted];
    assert.deepEqual(took, [true, false, false]);
    const sent = "no send-back was recorded";
    assert.equal(existsSync(join(dir, REROUTE_FILE)), false, sent);
    assert.equal(reroutesLeft([], 44, "next-ticket"), 2);
    hub.deps.isOpen = () => false;
    release(hub);
    assert.deepEqual(hub.asked, [], "no question was put to the owner");
    const extra = "no follow-up means no extra comment";
    assert.equal(followUps(hub).length, note ? 1 : 0, extra);
  }
});

test("the owner's answer comes first, and both directions are used", (t) => {
  const hub = fakeIssue();
  act(hub, stopped(t));
  hub.deps.isOpen = () => false;
  release(hub);
  post(hub, answerBody("Keep the old parser?", "No, drop it."));
  const first = route(hub, scratch(t));
  const asked = "The workflow asked the owner: Keep the old parser? ";
  const answered = "The owner answered: No, drop it. The workflow wrote";
  assert.ok(first.note.startsWith(asked + answered), first.note);
  assert.ok(first.answer > 0 && first.follow_up > 0);
  assert.equal(followed(wait.repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t)).note, "");
});

test("a send-back within the same run reaches its stage as before", (t) => {
  const hub = fakeIssue();
  const direction = "Rename the parser test to match its file, then push.";
  const back = { act: "reroute", owner: "next-ticket", note: direction };
  const dir = stopped(t, { ...back, waits_on: "" });
  const acted = act(hub, dir);
  const sent = [acted.rerouted, acted.owner, acted.parked];
  assert.deepEqual(sent, [true, "next-ticket", false]);
  const none = "a send-back keeps no follow-up on the issue";
  assert.deepEqual(followUps(hub), [], none);
  const routed = route(hub, dir);
  const got = [routed.action, routed.note, routed.follow_up];
  assert.deepEqual(got, ["next-ticket", direction, 0]);
  // #191: the route only hands the direction over. The send-back counts as
  // followed once settle has recorded the step that read it.
  const [kept] = JSON.parse(readFileSync(join(dir, REROUTE_FILE), "utf8"));
  assert.equal(kept.followed, false);
  assert.equal(routed.rerouted, 1);
  markFollowed(dir, routed.rerouted);
  const [done] = JSON.parse(readFileSync(join(dir, REROUTE_FILE), "utf8"));
  assert.equal(done.followed, true);
});

// #54 merged while the resolver ran, so the workflow refuses the wait and
// holds #44 quietly. The next run's retry note quotes the follow-up whole.
test("a refused wait keeps the follow-up for the retry", (t) => {
  const hub = fakeIssue();
  hub.deps.isOpen = () => false;
  const acted = act(hub, stopped(t));
  assert.deepEqual([acted.parked, acted.waits_on], [true, ""]);
  const [park] = parksOn(hub);
  assert.ok(park.blocked.includes(FOLLOW_UP), park.blocked);
  assert.deepEqual(release(hub).retried, [44]);
  const said = `The resolver's follow-up: ${FOLLOW_UP}`;
  const retry = hub.comments.find(({ body }) => body.includes("Trying again"));
  assert.ok(retry?.body.includes(said), retry?.body);
});
