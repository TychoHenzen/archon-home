import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { stuckPark, waitPark } from "./parks.mjs";
import { classify } from "./queue.mjs";
import { reaskPlan, sweep } from "./reask.mjs";
import { pickRoot } from "./route.mjs";
import { issue, item, REPO } from "./testing/fake-project.mjs";
import { world } from "./testing/split-world.mjs";
import { waitStates } from "./waited.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

const parkComment = (id, { blocked, unblocks_when: unblocksWhen }) => ({
  id,
  body: renderParkedRecord({ blocked, unblocksWhen }),
  author_association: "OWNER",
});

function heldWorld(waitsFor) {
  const found = world({ extra: { comments: [parkComment(30, waitPark(waitsFor, "it builds on #747"))] } });
  found.issues.push(issue(747, { state: "closed", state_reason: "completed" }));
  found.items.push(item(747, "Done"));
  return found;
}

const DEPS = (open) => ({
  answer: () => null,
  put: () => {},
  park: () => ({ ok: true }),
  isOpen: () => open,
  note: () => {},
  drop: () => {},
  now: () => 0,
});

test("E2: the sweep releases a hold on such a sub-issue once the issue it waits for closes", () => {
  const taken = heldWorld("#747");
  const { groups } = classify(taken);
  const planned = reaskPlan({ groups, issues: taken.issues, asking: new Set() });
  assert.deepEqual(
    planned.map(({ number, act, on }) => [number, act, on]),
    [[12, "wait", "#747"]],
  );
  const report = sweep({ plan: waitStates(planned, taken), repository: REPO, cwd: ".", deadline: 1 }, DEPS(true));
  assert.deepEqual(report.unparked, [12]);
  assert.deepEqual(report.waiting, []);
});

test("E2: the same hold stays while the issue it waits for is open", () => {
  const taken = heldWorld("#747");
  taken.issues = taken.issues.map((found) => (found.number === 747 ? issue(747) : found));
  const { groups } = classify(taken);
  const planned = waitStates(reaskPlan({ groups, issues: taken.issues, asking: new Set() }), taken);
  const report = sweep({ plan: planned, repository: REPO, cwd: ".", deadline: 1 }, DEPS(false));
  assert.deepEqual([report.unparked, report.waiting], [[], [12]]);
});

test("Keeps: a hold that waits for a person is still not released by the sweep", () => {
  const taken = world({
    extra: {
      comments: [parkComment(31, stuckPark("review failed"))],
    },
  });
  const { groups } = classify(taken);
  const planned = reaskPlan({ groups, issues: taken.issues, asking: new Set() });
  assert.deepEqual(planned.map(({ number, act }) => [number, act]), [[12, "keep"]]);
  const report = sweep({ plan: planned, repository: REPO, cwd: ".", deadline: 1 }, DEPS(true));
  assert.deepEqual([report.stuck, report.unparked, report.released], [[12], [], []]);
});

test("E3: a queue that takes nothing names the held group's sub-issue, its pull request and the reason", () => {
  const stuck = world({ parentBranch: true });
  stuck.issues = stuck.issues.map((found) => (found.number === 10 ? { ...found, state: "open" } : found));
  const classified = classify(stuck);
  const group = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === 10);
  assert.equal(group.kind, "hold");
  assert.deepEqual(group.leftOut, [{ issue: 12, pulls: [70] }]);
  const picked = pickRoot("merge", classified, { readiness: new Map() });
  assert.equal(picked.issue, null);
  const named = /^no root waits for the merge queue\. #12 \(open pull request #70\) is left out because /u;
  assert.match(picked.reason, named);
  assert.ok(picked.reason.includes("the group of #10 is held: "), picked.reason);
  assert.ok(picked.reason.includes(group.reasons[0]), picked.reason);
});

test("E3: a queue with nothing left out says only that no root waits", () => {
  const picked = pickRoot("merge", classify({ ...world(), items: [], issues: [] }), { readiness: new Map() });
  assert.equal(picked.reason, "no root waits for the merge queue");
});
