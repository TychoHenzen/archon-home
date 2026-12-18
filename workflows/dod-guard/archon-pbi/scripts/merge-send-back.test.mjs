// #191: the resolver's send-back to the merge, with a written direction, is
// followed by the merging session, not dropped by the merge script, and the
// send-back counts as followed only once a step that read it has settled.

import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { fakeIssue } from "./testing/fake-issue.mjs";
import { HEAD, flagsOf, merged } from "./testing/merge-run.mjs";
import { limitedRun } from "./testing/pbi-run.mjs";
import { route } from "./testing/retry-route.mjs";
import { scratch } from "./testing/retry-run.mjs";
import { DIRECTION, followedIn, sentBack, settled } from "./testing/send-back-run.mjs";

const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...plain } = process.env;
const routed = (dir) => route(fakeIssue(), dir, "merge");
const merge = (t, first) => merged({ ...flagsOf(t, { ...first, owner: "complete-pr", pull_request: 70 }), head: HEAD });

test("E1: the merging session gets the send-back's direction and no script merges first", (t) => {
  const dir = scratch(t);
  sentBack(dir);
  const first = routed(dir);
  assert.deepEqual([first.action, first.chose, first.rerouted], ["assess", "complete-pr", 1]);
  assert.ok(first.note.startsWith(DIRECTION), first.note);
  assert.equal(first.answer + first.follow_up + first.retry_note, 0, "no comment holds it");
  const { result, calls } = merge(t, first);
  assert.equal(result.route, "session", result.summary);
  assert.match(result.summary, /the direction in send-back 1 directs this step/u);
  assert.deepEqual(calls, ["wait-required-checks.mjs"], "no merge script ran");
});

test("E2: a merge cut off by a usage limit gets the direction again, and settle then marks it followed", (t) => {
  const dir = scratch(t);
  sentBack(dir);
  const first = routed(dir);
  assert.deepEqual(followedIn(dir), [false], "routing alone does not follow it");
  settled(t, dir, { pick: { rerouted: first.rerouted }, env: limitedRun(t) });
  assert.deepEqual(followedIn(dir), [false], "the cut-off step did not finish");
  const again = routed(dir);
  assert.deepEqual([again.rerouted, again.chose], [1, "complete-pr"]);
  assert.ok(again.note.startsWith(DIRECTION), again.note);
  settled(t, dir, { pick: { rerouted: again.rerouted }, env: plain });
  assert.deepEqual(followedIn(dir), [true], "the step that read it ran");
  const after = routed(dir);
  assert.equal(after.rerouted, 0);
  assert.ok(!after.note.includes(DIRECTION), "no later step gets it");
});

test("Keeps: a send-back with no written direction still merges by script", (t) => {
  const dir = scratch(t);
  sentBack(dir, "");
  const first = routed(dir);
  assert.equal(first.rerouted, 0, "the workflow's own sentence is no direction");
  assert.deepEqual(followedIn(dir), [true], "nothing waits, so it is followed at once");
  const { result, calls } = merge(t, first);
  assert.equal(result.route, "merged", result.summary);
  assert.deepEqual(calls, ["ordinary-proof.mjs", "complete-pr.mjs"]);
});

test("Keeps: a send-back is marked followed once", (t) => {
  const dir = scratch(t);
  sentBack(dir);
  settled(t, dir, { pick: { rerouted: 1 }, env: plain });
  settled(t, dir, { pick: { rerouted: 1 }, env: plain });
  settled(t, dir, { pick: {}, env: plain });
  assert.deepEqual(followedIn(dir), [true]);
});

test("Keeps: a send-back to another step reaches that step's note, and is followed after it", (t) => {
  const dir = scratch(t);
  sentBack(dir, "Fix only the lint finding.", "fix-pr-review");
  const first = routed(dir);
  assert.deepEqual([first.chose, first.rerouted], ["fix-pr-review", 1]);
  assert.ok(first.note.startsWith("Fix only the lint finding."), first.note);
  settled(t, dir, { pick: { rerouted: first.rerouted, owner: "fix-pr-review" }, env: plain });
  assert.deepEqual(followedIn(dir), [true]);
});
