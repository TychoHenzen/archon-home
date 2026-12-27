// #157 E2: the note the pick gives a review is the one its planner reads, so
// settle and the resolver record a review as following the hold's reason and
// nothing else. The owner's answer and the follow-up stay waiting for the
// next step that reads them (review-direction.test.mjs). Each test runs the
// pick node's own script from the workflow (testing/nodes.mjs).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answerBody } from "./answers.mjs";
import { stepOf } from "./step.mjs";
import { fakeIssue, post } from "./testing/fake-issue.mjs";
import { bashOf } from "./testing/nodes.mjs";
import { route } from "./testing/retry-route.mjs";
import { REASON, retried, scratch } from "./testing/retry-run.mjs";

const STEP = "archon-pbi-step/pbi-step.yaml";

// The pick node's output for the route's output and the assessment's choice
// (null for a scripted pick), which Archon gives the script as JSON.
function picked(t, routed, assessed) {
  const file = join(scratch(t), "pick.mjs");
  writeFileSync(file, bashOf(STEP, "pick", "script"));
  const env = {
    ...process.env,
    INPUTS_ROUTED: JSON.stringify(routed),
    INPUTS_ASSESSED: JSON.stringify(assessed),
  };
  const run = spawnSync(process.execPath, [file], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const choice = (owner) => ({
  owner,
  pull_request: 8,
  branch: "codex/50-x",
  finding_ids: "",
  reason: "the pick",
});
const REVIEWED = { outcome: "advanced", summary: "REQUEST_CHANGES" };

test("E2: a review is recorded as following the reason it read", (t) => {
  const hub = retried(t, "fix-pr-review");
  post(hub, answerBody("Review it now?", "Yes, then merge."));
  const routed = route(hub, scratch(t), "merge");
  assert.ok(routed.note.includes("Yes, then merge."), routed.note);

  const pick = picked(t, routed, choice("review-pr"));
  assert.ok(pick.note.includes(REASON));
  assert.equal(pick.note, routed.review_note);
  assert.equal(pick.review_note, undefined, "one note, not two");
  assert.deepEqual([pick.answer, pick.retry_note], [routed.answer, routed.retry_note]);
  assert.equal(stepOf({ pick, review: REVIEWED }).note, pick.note);
});

test("E2: a review with only the answer waiting is recorded without a note", (t) => {
  const hub = fakeIssue();
  post(hub, answerBody("Review it now?", "Yes, then merge."));
  const routed = route(hub, scratch(t), "merge");
  assert.ok(routed.answer > 0 && routed.note.includes("Yes, then merge."), routed.note);

  const pick = picked(t, routed, choice("review-pr"));
  assert.equal(pick.note, "", "the review read no direction");
  assert.equal(pick.answer, routed.answer, "its id stays for settle to leave waiting");
  assert.equal(stepOf({ pick, review: REVIEWED }).note, "");
});

test("Keeps: every other pick carries the route's whole note", (t) => {
  const hub = retried(t, "fix-pr-review");
  post(hub, answerBody("Go on?", "Yes."));
  const routed = route(hub, scratch(t), "merge");
  const owners = ["fix-pr-review", "complete-pr", "repair-check", "blocked"];
  for (const pick of [null, ...owners.map(choice)]) {
    const out = picked(t, routed, pick);
    assert.equal(out.note, routed.note, pick?.owner ?? "scripted");
    assert.equal(out.review_note, undefined);
  }
});
