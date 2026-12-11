// A wait with a follow-up, from the resolver's answer to the next run's
// steps, on one issue of a fake GitHub. The act node holds #44 until #54
// closes and keeps the resolver's follow-up beside the hold; the build
// queue's reask, or the owner by hand, releases the hold; and the next run's
// route hands the follow-up to its first step on #44, once. Only gh is faked.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answerBody, awaitedOf } from "./ask.mjs";
import { readPending } from "./follow-up.mjs";
import { actCommand, followed, routeOf } from "./pbi.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { REROUTE_FILE, reroutesLeft } from "./resolve.mjs";
import { fakeIssue, parksOn, post } from "./testing/fake-issue.mjs";

const repository = "o/r";
const FOLLOW_UP = "Merge main into the branch, then run the tests again.";
const REASON = "The build needs the parser change that pull request #54 makes.";
const STALE =
  "The workflow wrote this follow-up while #44 waited for #54, before #54 closed, so parts of it may be out of date. " +
  "Check each part against GitHub first, and drop any part that no longer applies.";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "pbi-follow-up-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The build stopped on #44, and the resolver answered; act reads both from
// the run's folder, where settle and keep-resolve leave them.
function stopped(t, resolved = {}) {
  const dir = scratch(t);
  const blocked = "The tests fail until the parser change in #54 merges.";
  const step = { issue: 44, owner: "next-ticket", outcome: "blocked", blocked, unblocks_when: "#54 merges." };
  const stop = { decision: "resolve", step, parked: false, issue: 44, blocked, unblocks_when: step.unblocks_when };
  writeFileSync(join(dir, "settled.json"), JSON.stringify({ ...stop, note: "", owners: "next-ticket", question: "" }));
  const wait = { act: "wait", owner: "", note: FOLLOW_UP, waits_on: "#54", moves_to: "", question: "", reason: REASON };
  writeFileSync(join(dir, "resolved.json"), JSON.stringify({ ...wait, ...resolved }));
  return dir;
}

const act = (hub, dir) => JSON.parse(actCommand({ queue: "build", repository, dir, repo: dir }, hub.deps).out);

// The build queue's reask over #44.
function release(hub) {
  const issues = [{ number: 44, state: "open", comments: [...hub.comments] }];
  const plan = reaskPlan({ groups: [{ rootIssueNumber: 44 }], issues, asking: new Set() });
  return sweep({ plan, repository, cwd: ".", deadline: BUDGET_MS }, hub.deps);
}

// #44 is an In Progress spec root, which the build queue resumes with its build.
const group = {
  rootIssueNumber: 44,
  order: 0,
  kind: "in-progress",
  status: "In Progress",
  build: "plain",
  flow: "spec",
  reasons: [],
  unfinishedBranch: false,
  openPullRequest: false,
};
const classified = { groups: [group], missingEvidence: [] };

// One step's route in the run folder `dir`, reading #44's comments.
function route(hub, dir) {
  const args = { queue: "build", repository, dir, issue: "44", history: join(dir, "history.json"), flow: "spec" };
  const pendingOf = (repo, issue) => readPending(repo, issue, hub.gh);
  return routeOf(args, { queueOf: () => ({ classified, verdicts: new Map() }), pendingOf });
}

const followUps = (hub) => hub.comments.filter(({ body }) => body.includes(FOLLOW_UP));

test("E1: the next run's first step on #44 gets the follow-up as its direction once #54 closes, and the step after it none", (t) => {
  const hub = fakeIssue();
  const acted = act(hub, stopped(t));
  assert.deepEqual([acted.parked, acted.waits_on, acted.problem], [true, "#54", ""]);
  const [park] = parksOn(hub);
  assert.deepEqual(awaitedOf(park.blocked), { on: "#54", reason: REASON }, "the hold says only what #44 waits for");
  assert.equal(followUps(hub).length, 1, "the owner reads the follow-up in a comment of its own");

  assert.deepEqual(release(hub).waiting, [44], "the hold stays while #54 is open");
  hub.deps.isOpen = () => false;
  assert.deepEqual(release(hub).unparked, [44], "the hold comes off once #54 closes");
  assert.deepEqual(parksOn(hub), []);

  const run = scratch(t);
  const first = route(hub, run);
  assert.equal(first.action, "next-ticket");
  assert.ok(first.note.endsWith(`The follow-up: ${FOLLOW_UP}`), first.note);
  assert.equal(followed(repository, first, hub.gh), "", "settle marks it used once the step is recorded");
  const second = route(hub, run);
  assert.deepEqual([second.action, second.note, second.follow_up], ["next-ticket", "", 0]);
  assert.equal(followUps(hub).length, 1, "the follow-up stays on the issue for the owner to read");
});

test("E2: the follow-up says it was written before #54 closed and is checked against GitHub first", (t) => {
  const hub = fakeIssue();
  act(hub, stopped(t));
  hub.deps.isOpen = () => false;
  release(hub);
  const { note } = route(hub, scratch(t));
  assert.equal(note, `${STALE} The follow-up: ${FOLLOW_UP}`);
});

test("E3: a hold comment deleted by hand still lets the next run's first step get the follow-up", (t) => {
  const hub = fakeIssue();
  act(hub, stopped(t));
  hub.deps.park({ action: "unpark" });
  assert.deepEqual(parksOn(hub), [], "the owner deleted the hold comment while #54 is still open");
  const swept = release(hub);
  assert.deepEqual([swept.waiting, swept.unparked], [[], []], "reask has no hold left to release");
  const first = route(hub, scratch(t));
  assert.equal(first.action, "next-ticket");
  assert.equal(first.note, `${STALE} The follow-up: ${FOLLOW_UP}`);
});

test("a wait asks the owner nothing and uses up none of the run's send-backs, follow-up or not", (t) => {
  for (const note of [FOLLOW_UP, ""]) {
    const hub = fakeIssue();
    const dir = stopped(t, { note });
    const acted = act(hub, dir);
    assert.deepEqual([acted.parked, acted.asked, acted.rerouted], [true, false, false]);
    assert.equal(existsSync(join(dir, REROUTE_FILE)), false, "no send-back was recorded");
    assert.equal(reroutesLeft([], 44, "next-ticket"), 2);
    hub.deps.isOpen = () => false;
    release(hub);
    assert.deepEqual(hub.asked, [], "no question was put to the owner");
    assert.equal(followUps(hub).length, note ? 1 : 0, "no follow-up means no extra comment");
  }
});

test("the owner's answer comes before the follow-up, and the step uses both", (t) => {
  const hub = fakeIssue();
  act(hub, stopped(t));
  hub.deps.isOpen = () => false;
  release(hub);
  post(hub, answerBody("Keep the old parser?", "No, drop it."));
  const first = route(hub, scratch(t));
  assert.match(first.note, /^The workflow asked the owner: Keep the old parser\? The owner answered: No, drop it\. The workflow wrote/u);
  assert.ok(first.answer > 0 && first.follow_up > 0);
  assert.equal(followed(repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t)).note, "");
});

test("a direction for #44 sent back within the same run reaches its stage as before", (t) => {
  const hub = fakeIssue();
  const direction = "Rename the parser test to match its file, then push.";
  const dir = stopped(t, { act: "reroute", owner: "next-ticket", note: direction, waits_on: "" });
  const acted = act(hub, dir);
  assert.deepEqual([acted.rerouted, acted.owner, acted.parked], [true, "next-ticket", false]);
  assert.deepEqual(followUps(hub), [], "a send-back keeps no follow-up on the issue");
  const routed = route(hub, dir);
  assert.deepEqual([routed.action, routed.note, routed.follow_up], ["next-ticket", direction, 0]);
  const [kept] = JSON.parse(readFileSync(join(dir, REROUTE_FILE), "utf8"));
  assert.equal(kept.followed, true);
});
