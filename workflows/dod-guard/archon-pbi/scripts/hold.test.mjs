// A quiet hold from start to retry, on one issue of a fake GitHub: the
// resolver holds the root with advice for the next run, the build queue's
// reask releases it, and the retrying run reads the issue's comments, as the
// resolver and every stage do. Each step uses the scripts' own code; only gh
// is faked.

import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { HOLD_LIMIT, RETRIED, holdIssue, holdOf } from "./ask.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { resolution } from "./resolve.mjs";

const { parkedRecords, renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

const REPOSITORY = "o/r";
const ISSUE = 57;

// The issue's comments, oldest first, in the shape the snapshot keeps them,
// and gh's reads and writes on them as the scripts' seams take them.
function github() {
  const comments = [];
  const asked = [];
  let next = 100;
  const post = (body) => comments.push({ id: next++, body, author_association: "OWNER" });
  const remove = (id) => comments.splice(comments.findIndex((comment) => comment.id === id), 1);
  const parks = () => parkedRecords(comments);
  const deps = {
    retried: () => comments.some(({ body }) => body.includes(RETRIED)),
    park: ({ action, blocked, unblocksWhen }) => {
      if (action === "park" && parks().length === 0) {
        post(renderParkedRecord({ blocked, unblocksWhen }));
      }
      if (action === "unpark") {
        parks().forEach(({ commentId }) => remove(commentId));
      }
      return { ok: true, problem: null, parked: parks() };
    },
    note: (repository, issue, body) => post(body),
    drop: (repository, id) => remove(id),
    put: (question) => asked.push(question),
    answer: () => null,
    isOpen: () => true,
    now: () => 0,
  };
  return { comments, asked, deps, parks };
}

// The resolver's hold, as the act node turns its answer into the reason.
function resolverHold(reason) {
  const decision = { issue: ISSUE, step: { owner: "next-ticket" }, blocked: "the build stopped" };
  const chosen = resolution({
    queue: "build",
    repository: REPOSITORY,
    issue: ISSUE,
    decision,
    resolved: { act: "hold", reason },
    reroutes: [],
    isOpen: () => true,
    takesIssues: () => true,
  });
  return chosen.hold.reason;
}

const release = ({ comments, deps }) => {
  const plan = reaskPlan({
    groups: [{ rootIssueNumber: ISSUE }],
    issues: [{ number: ISSUE, state: "open", comments: [...comments] }],
    asking: new Set(),
  });
  return sweep({ plan, repository: REPOSITORY, cwd: ".", deadline: BUDGET_MS }, deps);
};

const SUFFIX = / \.\.\. \(the run's log has the rest\)$/u;

// What a hold comment quotes of its reason, without the pointer to the log.
const quoted = (park) => holdOf(park.blocked).reason.replace(SUFFIX, "");

const ADVICE =
  "next-ticket stopped because the render check found no frame with the beam. The cause is that " +
  "BeamNode is never added to the scene tree: Ship.tscn instances it, but Ship.gd frees the instance " +
  "in _ready when the ship has no tractor slot, and the test level's ship has none. The next run should " +
  "give the test level's ship a tractor slot, or move the free into the slot check, then rerun the " +
  "render check with the camera at the ship. Do not touch the beam shader, which the frames show is right.";

test("the run that retries a quiet hold reads all of the resolver's advice, while the hold comment quotes 300 characters", () => {
  assert.ok(ADVICE.length > HOLD_LIMIT, `${ADVICE.length} characters`);
  const hub = github();

  const held = holdIssue({ repository: REPOSITORY, issue: ISSUE, reason: resolverHold(ADVICE) }, hub.deps);
  assert.equal(held.ok, true);
  const [park] = hub.parks();
  assert.equal(holdOf(park.blocked).stuck, false, "the first stop is held for a retry");
  assert.ok(quoted(park).length <= HOLD_LIMIT, `the hold comment quotes ${quoted(park).length} characters`);
  assert.ok(ADVICE.startsWith(quoted(park)), "the hold comment quotes the advice's start");
  assert.match(park.unblocksWhen, /No question is asked\./u);

  const released = release(hub);
  assert.deepEqual([released.retried, released.asked, released.problems], [[ISSUE], [], []]);
  assert.deepEqual(hub.parks(), [], "the hold came off");

  const read = hub.comments.map(({ body }) => body);
  const note = read.find((body) => body.startsWith("## Trying again"));
  assert.ok(note?.includes(ADVICE), `the retry note reads: ${note}`);
  assert.equal(read.filter((body) => body.includes(ADVICE)).length, 1, "the advice is on the issue once");
  assert.deepEqual(hub.asked, [], "no one was asked");
});

test("a second quiet hold after the retry stays held, still quotes 300 characters, and asks no one", () => {
  const hub = github();
  holdIssue({ repository: REPOSITORY, issue: ISSUE, reason: resolverHold(ADVICE) }, hub.deps);
  release(hub);

  const again = `${ADVICE} The retry stopped on the same frame.`;
  assert.equal(holdIssue({ repository: REPOSITORY, issue: ISSUE, reason: resolverHold(again) }, hub.deps).ok, true);
  const [park] = hub.parks();
  assert.equal(holdOf(park.blocked).stuck, true, "the second stop is stuck");
  assert.ok(quoted(park).length <= HOLD_LIMIT, `the hold comment quotes ${quoted(park).length} characters`);

  const swept = release(hub);
  assert.deepEqual([swept.stuck, swept.retried, swept.asked], [[ISSUE], [], []]);
  assert.equal(hub.parks().length, 1, "the issue stays held");
  assert.deepEqual(hub.asked, [], "no one was asked");
});
