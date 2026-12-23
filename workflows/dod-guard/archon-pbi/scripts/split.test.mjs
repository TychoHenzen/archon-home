import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { stuckPark, waitPark } from "./parks.mjs";
import { classify, readinessOf } from "./queue.mjs";
import { reaskPlan, sweep } from "./reask.mjs";
import { pickRoot } from "./route.mjs";
import { detachDelivered } from "./split.mjs";
import { issue, item, REPO } from "./testing/fake-project.mjs";
import { waitStates } from "./waited.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

// CardCleaner, 2026-12-21: #585 groups #591, #593, #596 and #603, and was
// reopened as In Progress with no pull request of its own. Here #10 is that
// parent, #11 a closed sub-issue and #12 an open one with its own branch and
// open pull request #70.
const pull = (number, state = "open") => ({
  number,
  repository: REPO,
  state,
  mergedAt: null,
  head: { repository: REPO, ref: `codex/12-x`, sha: "abc1234" },
  base: { ref: "main" },
});

const under = (found, parentNumber) => ({
  ...found,
  fields: found.fields.map((field) =>
    field.name === "Parent issue" ? { ...field, value: { repository: REPO, number: parentNumber } } : field,
  ),
});
const child = (number, status, pulls = []) => under(item(number, status, pulls), 10);

function world({ parentPulls = [], parentBranch = false, status = "In Progress", extra = {} } = {}) {
  const linked = [{ repository: REPO, number: 70 }];
  return {
    repository: REPO,
    defaultBranch: "main",
    today: "2026-12-23",
    items: [
      item(10, status, parentPulls),
      child(11, "Done"),
      child(12, "In Progress", linked),
    ],
    issues: [
      issue(10, {
        children: [
          { repository: REPO, number: 11 },
          { repository: REPO, number: 12 },
        ],
      }),
      issue(11, { state: "closed", state_reason: "completed", parent: { repository: REPO, number: 10 } }),
      issue(12, { parent: { repository: REPO, number: 10 }, ...extra }),
    ],
    pullRequests: [pull(70), ...parentPulls.map(({ number }) => pull(number))],
    branches: [
      { name: "codex/12-x", openPullRequest: true },
      ...(parentBranch ? [{ name: "codex/10-x", openPullRequest: false }] : []),
    ],
  };
}

const roots = (classified) => classified.groups.map(({ rootIssueNumber }) => rootIssueNumber);

test("E1: an open sub-issue with its own pull request is a root the merge queue takes", () => {
  const classified = classify(world());
  assert.ok(roots(classified).includes(12), `the roots are ${roots(classified)}`);
  const found = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === 12);
  assert.equal(found.kind, "in-progress");
  const reviews = { pageInfo: { hasNextPage: false }, nodes: [] };
  const pulls = () => [{ number: 70, isCrossRepository: false, reviews }];
  const picked = pickRoot("merge", classified, { readiness: readinessOf(classified, pulls) });
  assert.equal(picked.issue, 12);
});

test("E1: the parent and its closed sub-issue stay in the parent's group", () => {
  const classified = classify(world());
  const group = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === 10);
  assert.deepEqual(group.members, [10, 11]);
});

test("Keeps: a parent delivered as one pull request stays one root with its sub-issues", () => {
  for (const delivered of [
    world({ parentPulls: [{ repository: REPO, number: 80 }] }),
    world({ parentBranch: true }),
  ]) {
    const classified = classify(delivered);
    assert.deepEqual(roots(classified), [10]);
    assert.deepEqual(classified.groups[0].members, [10, 11, 12]);
  }
  const unchanged = world({ parentBranch: true });
  assert.equal(detachDelivered(unchanged), unchanged);
});

test("a sub-issue with neither a branch nor a pull request stays in its parent's group", () => {
  const bare = world();
  bare.items = bare.items.map((found) => (found.content.number === 12 ? child(12, "Todo") : found));
  bare.branches = [];
  const classified = classify(bare);
  assert.deepEqual(roots(classified), [10]);
});

test("a sub-issue under a Todo parent is left in the parent's group", () => {
  assert.deepEqual(roots(classify(world({ status: "Todo" }))), [10]);
});

test("Keeps: a closed parent whose sub-issues are all delivered still reads as complete", () => {
  const done = world();
  const closed = (found) => ({ ...found, state: "closed", state_reason: "completed" });
  done.items = [
    { ...item(10, "Done"), fields: item(10, "Done").fields },
    { ...child(11, "Done") },
    child(12, "Done", [{ repository: REPO, number: 70 }]),
  ];
  done.issues = done.issues.map(closed);
  done.pullRequests = [{ ...pull(70, "closed"), mergedAt: "2026-12-22T10:00:00Z" }];
  done.branches = [];
  const classified = classify(done);
  assert.deepEqual(roots(classified), [10]);
  assert.equal(classified.groups[0].kind, "complete");
});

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
