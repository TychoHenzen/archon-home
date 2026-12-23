import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, readinessOf } from "./queue.mjs";
import { pickRoot } from "./route.mjs";
import { detachDelivered } from "./split.mjs";
import { item, REPO } from "./testing/fake-project.mjs";
import { child, pull, roots, world } from "./testing/split-world.mjs";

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
