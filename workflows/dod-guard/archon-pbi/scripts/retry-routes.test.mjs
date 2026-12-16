// #135: a hold's reason, which says what the next run should try, reaches the
// first stage that works on the issue after reask releases the hold, as that
// stage's direction, whichever queue runs it (testing/retry-run.mjs and
// testing/retry-route.mjs). retry-wiring.test.mjs checks the workflow's own
// text, retry-keeps.test.mjs what must keep working.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assess } from "./assess.mjs";
import { followed } from "./pending.mjs";
import {
  DIRECTION,
  ISSUE,
  repository,
  retried,
  retryNotes,
  scratch,
  STALE,
} from "./testing/retry-run.mjs";
import { route } from "./testing/retry-route.mjs";

test("E1: a retried build has the hold's reason as its direction", (t) => {
  const hub = retried(t, "next-ticket");
  const first = route(hub, scratch(t), "build");
  assert.equal(first.action, "next-ticket");
  assert.equal(first.note, DIRECTION);
  assert.ok(first.retry_note > 0);

  const used = "settle marks the note used once the step is recorded";
  assert.equal(followed(repository, first, hub.gh), "", used);
  const second = route(hub, scratch(t), "build");
  const after = [second.action, second.note, second.retry_note];
  assert.deepEqual(after, ["next-ticket", "", 0], "a later step gets none");
  assert.equal(retryNotes(hub).length, 1, "the note stays for the owner");
});

test("E2: a retried In Progress issue goes to the assess session", (t) => {
  const hub = retried(t, "fix-pr-review");
  const first = route(hub, scratch(t), "merge");
  assert.equal(first.action, "assess");
  assert.equal(first.note, DIRECTION);
  assert.ok(first.retry_note > 0);

  const gh = () => {
    throw new Error("assess read GitHub");
  };
  const inputs = { repository, issue: String(ISSUE), build: first.build };
  const asked = { ...inputs, answer: "0", "follow-up": "0" };
  const chosen = assess({ ...asked, "retry-note": `${first.retry_note}` }, gh);
  assert.equal(chosen.by, "session", "a scripted pick never reads a direction");
  const directs = /the retry note in comment \d+ directs this step/u;
  assert.match(chosen.reason, directs);

  assert.equal(followed(repository, first, hub.gh), "");
  const second = route(hub, scratch(t), "merge");
  assert.deepEqual([second.note, second.retry_note], ["", 0]);
});

test("E3: a retried refinement has the hold's reason as its direction", (t) => {
  const hub = retried(t, "refine");
  const first = route(hub, scratch(t), "refine");
  assert.equal(first.action, "refine");
  assert.equal(first.note, DIRECTION);
  assert.ok(first.retry_note > 0);
  assert.equal(followed(repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t), "refine").note, "");
});

test("a retry after a timeout hands the reason on, spending no retry", (t) => {
  const reason =
    "The check timed out after 1200000ms. Rerun it with a smaller sample.";
  const hub = retried(t, "next-ticket", reason);
  const [note] = retryNotes(hub);
  assert.ok(note.body.includes("<!-- pbi-hold timed out -->"));
  const kept = "a timeout keeps the one retry";
  assert.ok(!note.body.includes("<!-- pbi-hold retried -->"), kept);
  const first = route(hub, scratch(t), "build");
  assert.equal(first.note, `${STALE} The hold's reason: ${reason}`);
  assert.equal(followed(repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t), "build").note, "");
});
