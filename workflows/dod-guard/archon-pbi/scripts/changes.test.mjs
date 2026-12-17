import assert from "node:assert/strict";
import { test } from "node:test";
import { diffWatch } from "./changes.mjs";

const issue = (number, status, extra = {}) => ({
  project: 1,
  number,
  kind: "Issue",
  status,
  state: "OPEN",
  updatedAt: "2026-12-10T10:00:00Z",
  comments: 0,
  parent: null,
  children: 0,
  blockedBy: 0,
  blockers: 0,
  ...extra,
});
const watch = (...items) => ({ branches: 2, pulls: [{ number: 9, head: "codex/1-x", cross: false }], items });
const diff = (saved, now, options = {}) => diffWatch(saved, now, { queue: "build", ...options });

test("a watch that did not change, or only in a comment or a Status move, lists the issues to read again", () => {
  const saved = watch(issue(1, "Todo"), issue(2, "Todo"), issue(3, "Backlog"));
  assert.deepEqual(diff(saved, saved), { changed: [] });
  const now = watch(issue(1, "Todo", { comments: 1 }), issue(2, "Todo"), issue(3, "Todo"));
  const { changed } = diff(saved, now);
  assert.deepEqual(changed.map(({ number, status }) => [number, status]), [[1, "Todo"], [3, "Todo"]]);
  assert.equal(changed[0].was.comments, 0);
});

test("a snapshot two hours old lists every active issue, and not a pull request item", () => {
  const request = { project: 1, number: 7, kind: "PullRequest", status: "Todo", state: "OPEN", updatedAt: "x" };
  const saved = watch(issue(1, "Todo"), issue(2, "In Progress"), request);
  assert.deepEqual(diff(saved, saved, { aged: true }).changed.map(({ number }) => number), [1, 2]);
});

test("a change that a patch cannot express names why the whole Project is read", () => {
  const saved = watch(issue(1, "Todo"), issue(2, "Todo"));
  const reads = (now, queue, pattern) => assert.match(diff(saved, now, { queue }).whole, pattern);
  reads(watch(issue(1, "Todo")), "build", /#2 left the active items from Todo/u);
  reads(watch(issue(1, "Todo"), issue(2, "Todo"), issue(4, "Todo")), "build", /#4 joined the active items as Todo/u);
  reads(watch(issue(1, "Todo", { state: "CLOSED" }), issue(2, "Todo")), "build", /#1 was closed, reopened/u);
  reads({ ...saved, branches: 3 }, "build", /branch/u);
  reads({ ...saved, pulls: [] }, "build", /open pull requests changed/u);
  reads({ ...saved, items: null }, "build", /more open pull requests or active items/u);
  assert.match(diff(null, saved).whole, /no watch/u);
  assert.match(diff({ ...saved, items: undefined }, saved).whole, /more open pull requests or active items/u);
});

test("a Backlog root that joins or leaves is no change to the build or merge queue, but is one to refine", () => {
  const saved = watch(issue(1, "Todo"));
  const joined = watch(issue(1, "Todo"), issue(5, "Backlog"));
  for (const queue of ["build", "merge"]) {
    assert.deepEqual(diff(saved, joined, { queue }), { changed: [] }, queue);
    assert.deepEqual(diff(joined, saved, { queue }), { changed: [] }, queue);
  }
  assert.match(diff(saved, joined, { queue: "refine" }).whole, /#5 joined/u);
});

test("more changed issues than one read holds read the whole Project", () => {
  const many = (comments) => watch(...Array.from({ length: 51 }, (_, at) => issue(at + 1, "Todo", { comments })));
  assert.match(diff(many(0), many(1)).whole, /51 active issues changed or aged, more than 50/u);
});
