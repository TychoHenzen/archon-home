// archon-home #279: what the repair command tells a session to do with the
// pull request after it pushed a fix for a failed required check. The command
// asked every repair to rebind and read back a Preflight checkpoint, which an
// ordinary-path pull request never has (odd-assembly #24, pbi-merge-queue run
// c2e2e3e2). A session follows this text, so each test reads it folded.
import assert from "node:assert/strict";
import { test } from "node:test";
import { folded, mentions } from "./testing/prompt-text.mjs";

const REPAIR = "archon-pbi-step/commands/repair.md";

test("E1: an ordinary-path repair creates, rebinds and reads back no handoff and no checkpoint", () => {
  const repair = folded(REPAIR);
  mentions(repair, [
    'follow "Update mode" of `$INPUTS.dod_guard/skills/submit-draft-pr/SKILL.md` for the new head',
    "An ordinary-path pull request says `Handoff: none, ordinary path`.",
    "It has no handoff and no checkpoint, so create, rebind and read back " +
      "neither",
    "recheck its criteria at the new head and update the body",
    "Declare `advanced` once the new head is pushed and " +
      "the pull request is updated",
  ]);
  assert.doesNotMatch(repair, /once the new head is pushed and its checkpoint is read back;/u);
});

test("Keeps: a structured repair still rebinds its handoff and checkpoint and reads the checkpoint back", () => {
  mentions(folded(REPAIR), [
    "A structured pull request names an implementation handoff:",
    "rebind the handoff and the Preflight checkpoint to the new head, and read the checkpoint back.",
    "and for a structured pull request once its checkpoint is read back too",
    "The next iteration waits for the head's checks through complete-pr.",
  ]);
});

test("Keeps: a repair never weakens a test and runs no review", () => {
  mentions(folded(REPAIR), [
    "Never weaken, skip or delete a test just to make the job pass.",
    "Run no review.",
    "Declare `blocked` when the cause is not fixable on this branch, naming the failing job.",
  ]);
});

test("ready PR recovery verifies the draft before Update mode", () => {
  const repair = folded(REPAIR);
  const recovery = new RegExp(
    "After a successful repair push.*repair-draft\\.mjs.*" +
      "If verification fails, report `blocked`.*Then follow \"Update mode\"",
    "u",
  );
  assert.match(repair, recovery);
});

test("E3: failed Update mode leaves the same PR draft and retryable", () => {
  const repair = folded(REPAIR);
  mentions(repair, [
    "If Update mode fails after the conversion",
    "leave the same pull request as a draft",
    "report the failed operation and observed state so the queue can retry its update",
    "Never mark it ready unless the repair and update succeeded",
  ]);
});
