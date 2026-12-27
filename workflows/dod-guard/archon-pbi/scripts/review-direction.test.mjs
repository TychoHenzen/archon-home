// #157 E2: a review leaves the resolver's follow-up and the owner's answer
// waiting, and the next step that reads a direction shows them. A review's
// planner still reads the hold's reason, and no judge reads any direction.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answerBody } from "./answers.mjs";
import { followed } from "./pending.mjs";
import { fakeIssue, post } from "./testing/fake-issue.mjs";
import { FOLLOW_UP } from "./testing/follow-up-run.mjs";
import { route } from "./testing/retry-route.mjs";
import {
  act,
  REASON,
  release,
  repository,
  retried,
  scratch,
  stopped,
} from "./testing/retry-run.mjs";
import { yamlNode } from "./testing/nodes.mjs";

const STEP = "archon-pbi-step/pbi-step.yaml";

// #50 waits for #54 and the resolver left FOLLOW_UP beside the hold, which
// came off once #54 closed.
function followedUp(t) {
  const hub = fakeIssue();
  const dir = stopped(t, "next-ticket");
  const wait = { act: "wait", owner: "", note: FOLLOW_UP, waits_on: "#54" };
  const rest = { moves_to: "", question: "", reason: "#54 comes first." };
  const answer = JSON.stringify({ ...wait, ...rest });
  writeFileSync(join(dir, "resolved.json"), answer);
  act(hub, dir);
  hub.deps.isOpen = () => false;
  release(hub);
  return hub;
}

test("E2: a review leaves the follow-up for the fix step", (t) => {
  const hub = followedUp(t);
  const first = route(hub, scratch(t), "merge");
  assert.equal(first.action, "assess");
  assert.ok(first.follow_up > 0 && first.note.includes(FOLLOW_UP), first.note);

  const review = { ...first, owner: "review-pr", pull_request: 8 };
  assert.equal(followed(repository, review, hub.gh), "");
  const second = route(hub, scratch(t), "merge");
  const waiting = [second.follow_up, second.note];
  assert.deepEqual(waiting, [first.follow_up, first.note], "still waiting");

  const fix = { ...second, owner: "fix-pr-review", pull_request: 8 };
  assert.equal(followed(repository, fix, hub.gh), "");
  const third = route(hub, scratch(t), "merge");
  const used = [third.follow_up, third.note];
  assert.deepEqual(used, [0, ""], "used after the fix");
});

test("E2: a review leaves the answer waiting, follows the reason", (t) => {
  const hub = retried(t, "fix-pr-review");
  post(hub, answerBody("Review it now?", "Yes, then merge."));
  const first = route(hub, scratch(t), "merge");
  assert.ok(first.answer > 0 && first.retry_note > 0);
  assert.ok(first.review_note.includes(REASON));
  assert.match(first.review_note, /Review prep checked the GitHub head/u);
  assert.doesNotMatch(first.review_note, /Check each part against GitHub|Yes, then merge/u);
  assert.match(first.note, /Check each part against GitHub/u);

  const review = { ...first, owner: "review-pr", pull_request: 8 };
  assert.equal(followed(repository, review, hub.gh), "");
  const second = route(hub, scratch(t), "merge");
  assert.deepEqual([second.answer, second.retry_note], [first.answer, 0]);
  assert.ok(second.note.includes("Yes, then merge."), second.note);
  assert.equal(second.review_note, "");
});

test("Keeps: every other stage uses what it read, whatever it is", (t) => {
  for (const owner of ["fix-pr-review", "complete-pr", "repair-check"]) {
    const hub = retried(t, owner);
    post(hub, answerBody("Go on?", "Yes."));
    const first = route(hub, scratch(t), "merge");
    assert.equal(followed(repository, { ...first, owner }, hub.gh), "");
    const after = route(hub, scratch(t), "merge");
    assert.deepEqual([after.answer, after.retry_note, after.note], [0, 0, ""]);
  }
});

test("Keeps: the planner takes the pick's note and no judge a note", () => {
  assert.ok(yamlNode(STEP, "review-plan").includes('note: "$pick.output.note"'));
  assert.doesNotMatch(yamlNode(STEP, "pick"), /review_note: \{ type/u, "pick outputs one note");
  for (const id of ["review-batches", "review-judging", "review-merging"]) {
    assert.doesNotMatch(yamlNode(STEP, id), /note|\$pick/u, id);
  }
});
