// #157 E1: a merge the assessment session picks while the owner's answer
// waits is done by the session that reads it, not by the merge script, which
// reads no comment; the answer is marked used only after that step. Each test
// runs the merge node's own text from the workflow (testing/nodes.mjs), with
// node and git faked, so the flags it hands complete.mjs are the real ones.

import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBody } from "./answers.mjs";
import { followed } from "./pending.mjs";
import { fakeIssue, post } from "./testing/fake-issue.mjs";
import { HEAD, flagsOf, merged } from "./testing/merge-run.mjs";
import { route } from "./testing/retry-route.mjs";
import { repository, scratch } from "./testing/retry-run.mjs";

test("E1: the answer reaches the session that merges, then is used", (t) => {
  const hub = fakeIssue();
  const said = "Merge only once the README names the new flag.";
  post(hub, answerBody("May #50 merge now?", said));
  const first = route(hub, scratch(t), "merge");
  assert.equal(first.action, "assess");
  assert.ok(first.answer > 0 && first.note.includes(said), first.note);

  const pick = { ...first, owner: "complete-pr", pull_request: 70 };
  const { result, calls } = merged({ ...flagsOf(t, pick), head: HEAD });
  assert.equal(result.route, "session", result.summary);
  assert.match(result.summary, /the answer in comment \d+ directs this step/u);
  assert.deepEqual(calls, ["wait-required-checks.mjs"], "nothing merged");

  const again = route(hub, scratch(t), "merge");
  assert.equal(again.answer, first.answer, "the merge did not use it");
  assert.equal(followed(repository, pick, hub.gh), "", "the step ran");
  const after = route(hub, scratch(t), "merge");
  assert.deepEqual([after.answer, after.note], [0, ""]);
});

test("Keeps: with no direction waiting the script merges", (t) => {
  const hub = fakeIssue();
  const first = route(hub, scratch(t), "merge");
  const ids = [first.answer, first.follow_up, first.retry_note];
  assert.deepEqual(ids, [0, 0, 0]);
  const pick = { ...first, owner: "complete-pr", pull_request: 70 };
  const args = { ...flagsOf(t, pick), head: HEAD };
  assert.equal(args.answer + args["follow-up"] + args["retry-note"] + args.rerouted, "0000");
  const { result, calls } = merged(args);
  assert.equal(result.route, "merged", result.summary);
  assert.deepEqual(calls, ["ordinary-proof.mjs", "complete-pr.mjs"]);
});

test("a follow-up or a retry note sends the merge to the session too", (t) => {
  for (const key of ["follow_up", "retry_note"]) {
    const pick = { pull_request: 70, answer: 0, follow_up: 0, retry_note: 0 };
    const args = { ...flagsOf(t, { ...pick, [key]: 31 }), head: HEAD };
    const { result, calls } = merged(args);
    assert.equal(result.route, "session", key);
    assert.deepEqual(calls, ["wait-required-checks.mjs"], key);
  }
});
