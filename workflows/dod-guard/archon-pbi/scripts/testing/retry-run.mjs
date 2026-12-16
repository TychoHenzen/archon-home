// A quiet hold on one issue of a fake GitHub (fake-issue.mjs): a stage
// stopped on #50 and the resolver chose to hold it with a reason (stopped,
// act), and the build queue's reask releases it with a "Trying again" note
// (release). retry-route.mjs routes the released issue. Only gh is faked.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actCommand } from "../pbi-settle.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "../reask.mjs";
import { fakeIssue } from "./fake-issue.mjs";

export const repository = "o/r";
export const ISSUE = 50;
export const REASON =
  "Merge main into the branch first, then rerun the example check.";
export const STALE =
  "The workflow held #50 when a stage stopped, wrote this reason, and then " +
  "released the hold to try again. The reason says what the next run " +
  "should try. It was written when the issue was held, so parts of it may " +
  "be out of date. Check each part against GitHub first, and drop any part " +
  "that no longer applies.";
export const DIRECTION = `${STALE} The hold's reason: ${REASON}`;

export function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "pbi-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The stage `owner` stopped on #50, and the resolver answered with a hold
// that carries `reason`. Act reads both from the run's folder, where settle
// and keep-resolve leave them.
export function stopped(t, owner, reason = REASON) {
  const dir = scratch(t);
  const blocked = `${owner} stopped before it finished.`;
  const step = { issue: ISSUE, owner, outcome: "blocked", blocked };
  const stop = { decision: "resolve", step, parked: false, issue: ISSUE };
  const more = { blocked, unblocks_when: "Someone fixes it.", note: "" };
  const settled = { ...stop, ...more, owners: owner, question: "" };
  writeFileSync(join(dir, "settled.json"), JSON.stringify(settled));
  const blank = { owner: "", note: "", waits_on: "", moves_to: "" };
  const resolved = { act: "hold", ...blank, question: "", reason };
  writeFileSync(join(dir, "resolved.json"), JSON.stringify(resolved));
  return dir;
}

export function act(hub, dir) {
  const args = { queue: "build", repository, dir, repo: dir };
  return JSON.parse(actCommand(args, hub.deps).out);
}

// The build queue's reask over #50.
export function release(hub) {
  const comments = [...hub.comments];
  const issues = [{ number: ISSUE, state: "open", comments }];
  const groups = [{ rootIssueNumber: ISSUE }];
  const plan = reaskPlan({ groups, issues, asking: new Set() });
  return sweep({ plan, repository, cwd: ".", deadline: BUDGET_MS }, hub.deps);
}

export const retryNotes = (hub) =>
  hub.comments.filter(({ body }) => body.includes("## Trying again"));

// A stage stops on #50, the resolver holds it quietly, and the next run's
// reask releases the hold. Returns the hub with the "Trying again" note.
export function retried(t, owner, reason = REASON) {
  const hub = fakeIssue();
  const held = act(hub, stopped(t, owner, reason));
  assert.deepEqual([held.parked, held.asked], [true, false]);
  assert.deepEqual(release(hub).retried, [ISSUE]);
  assert.equal(retryNotes(hub).length, 1);
  return hub;
}
