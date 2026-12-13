// A quiet hold from start to retry, on one issue of a fake GitHub: the
// resolver holds the root with advice for the next run, the build queue's
// reask releases it, and the retrying run reads the issue's comments, as the
// resolver and every stage do. Only gh is faked.

import assert from "node:assert/strict";
import { test } from "node:test";
import { adviceOn } from "./advice.mjs";
import { HOLD_LIMIT, holdOf } from "./parks.mjs";
import { holdIssue } from "./hold.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { resolution } from "./resolve.mjs";
import { fakeIssue, parksOn } from "./testing/fake-issue.mjs";

const at = { repository: "o/r", issue: 57 };

// The resolver's hold, as the act node turns its answer into the reason.
function resolverHold(reason) {
  const step = { owner: "next-ticket" };
  const chosen = resolution({
    queue: "build",
    ...at,
    decision: { issue: at.issue, step, blocked: "the build stopped" },
    resolved: { act: "hold", reason },
    reroutes: [],
    isOpen: () => true,
    takesIssues: () => true,
  });
  return chosen.hold.reason;
}

const hold = (hub, reason) =>
  holdIssue({ ...at, reason: resolverHold(reason) }, hub.deps);

const release = (hub) => {
  const comments = [...hub.comments];
  const issues = [{ number: at.issue, state: "open", comments }];
  const groups = [{ rootIssueNumber: at.issue }];
  const plan = reaskPlan({ groups, issues, asking: new Set() });
  const { repository } = at;
  return sweep({ plan, repository, cwd: ".", deadline: BUDGET_MS }, hub.deps);
};

// What the hold comment quotes of its reason, without the pointer to the log.
const quoted = (hub) => {
  const { reason } = holdOf(parksOn(hub)[0].blocked);
  return reason.replace(/ \.\.\. \(the run's log has the rest\)$/u, "");
};
const holding = (hub, text) =>
  hub.comments.filter(({ body }) => body.includes(text)).length;
const besideHold = (hub) => adviceOn(hub.comments).map(({ reason }) => reason);

const ADVICE = [
  "next-ticket stopped because the render check found no frame with the",
  "beam. BeamNode is never added to the scene tree: Ship.tscn instances it,",
  "but Ship.gd frees the instance in _ready when the ship has no tractor",
  "slot, and the test level's ship has none. The next run should give that",
  "ship a tractor slot, or move the free into the slot check, then rerun the",
  "render check with the camera at the ship. Leave the beam shader alone.",
].join(" ");

test("the retry of a quiet hold reads all of the resolver's advice", () => {
  assert.ok(ADVICE.length > HOLD_LIMIT, `${ADVICE.length} characters`);
  const hub = fakeIssue();
  assert.equal(hold(hub, ADVICE).ok, true);
  const [park] = parksOn(hub);
  assert.equal(holdOf(park.blocked).stuck, false, "held for a retry");
  assert.ok(quoted(hub).length <= HOLD_LIMIT, "the hold quotes 300 at most");
  assert.ok(ADVICE.startsWith(quoted(hub)), "it quotes the advice's start");
  assert.match(park.unblocksWhen, /No question is asked\./u);

  const { retried, asked, problems } = release(hub);
  assert.deepEqual([retried, asked, problems], [[at.issue], [], []]);
  assert.deepEqual(parksOn(hub), [], "the hold came off");
  const note = hub.comments.find(({ body }) => body.startsWith("## Trying"));
  assert.ok(note?.body.includes(ADVICE), `the retry note: ${note?.body}`);
  assert.equal(holding(hub, ADVICE), 1, "the advice is on the issue once");
  assert.deepEqual(hub.asked, [], "no one was asked");
});

test("a second stop stays held, with only its own advice beside it", () => {
  const hub = fakeIssue();
  hold(hub, ADVICE);
  release(hub);
  const again = `The retry stopped on the same frame. ${ADVICE}`;
  hold(hub, again);
  assert.equal(holdOf(parksOn(hub)[0].blocked).stuck, true, "stuck");
  assert.ok(quoted(hub).length <= HOLD_LIMIT, "the hold quotes 300 at most");
  const swept = release(hub);
  assert.deepEqual([swept.stuck, swept.retried], [[at.issue], []]);
  assert.equal(parksOn(hub).length, 1, "the issue stays held");
  assert.deepEqual(besideHold(hub), [again]);

  hub.deps.park({ action: "unpark" });
  const third = `It stopped a third time. ${ADVICE}`;
  hold(hub, third);
  assert.deepEqual(besideHold(hub), [third], "a deleted hold's advice went");
  assert.deepEqual(hub.asked, [], "no one was asked");
});
