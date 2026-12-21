// #86: how the queue reads a Todo root that has an owner reply. An unread reply
// counts as waiting for refinement, and the refine queue takes it even while
// its Todo limit holds back the other refinement. A reply after the build has
// started, beside a hold, or on a Backlog root changes nothing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./queue.mjs";
import { pickRoot, waitingRoots } from "./route.mjs";
import { issue, item } from "./testing/fake-project.mjs";
import {
  groupOf,
  OWNER,
  PARKED,
  projectWith,
  REPLY,
} from "./testing/reply-fixtures.mjs";

const NAME =
  "E1: the refine queue takes a replied Todo root while its Todo limit " +
  "holds back other refinement";
const GATE =
  "Todo roots ready for the build queue: 8 of 9 in Todo, " +
  "at or above todo_limit 8";
const STARTED =
  "a reply on an In Progress issue, or a Todo one with a branch, " +
  "changes nothing";
const HELD =
  "a held Todo root stays held and a Backlog root is left to its own " +
  "refinement";

test(NAME, () => {
  const replied = projectWith([OWNER(10, REPLY)]);
  const taken = {
    ...replied,
    items: [item(5, "Todo"), item(6, "Todo")],
    issues: [...replied.issues, { ...issue(6), body: "" }],
  };
  const classified = classify(taken);
  assert.deepEqual(
    classified.groups.map((group) => [group.rootIssueNumber, group.kind]),
    [
      [5, "needs-refinement"],
      [6, "needs-refinement"],
    ],
  );
  const none = new Map();
  assert.equal(pickRoot("refine", classified, { readiness: none, held: none, wait: GATE }).issue, 5);
  assert.equal(pickRoot("refine", classified, { readiness: none, held: none }).issue, 5);
  // A body that fails refinement still waits behind the limit.
  const [five, six] = taken.issues;
  const failing = classify({
    ...taken,
    issues: [{ ...five, comments: [] }, six],
  });
  assert.equal(pickRoot("refine", failing, { readiness: none, held: none, wait: GATE }).issue, null);
});

test("a replied root waits for refinement and is never ready to build", () => {
  const classified = classify(projectWith([OWNER(10, REPLY)]));
  const counts = waitingRoots(classified);
  assert.deepEqual([counts.build, counts.refine, counts.todo], [0, 1, 1]);
});

// Design decision 2: a reply after the build has started neither stops nor
// restarts it.
test(STARTED, () => {
  const started = classify(
    projectWith([OWNER(10, REPLY)], {
      items: [item(5, "In Progress")],
      branches: [{ name: "codex/5-x", openPullRequest: true }],
    }),
  );
  assert.equal(started.groups[0].kind, "in-progress");
  assert.equal(started.groups[0].replied, undefined);

  const stalled = classify(
    projectWith([OWNER(10, REPLY)], {
      branches: [{ name: "codex/5-x", openPullRequest: false }],
    }),
  );
  const [five] = stalled.groups;
  assert.deepEqual(
    [five.kind, five.unfinishedTodo, five.replied],
    ["hold", true, undefined],
  );
  assert.equal(pickRoot("build", stalled, { readiness: new Map() }).issue, 5);
});

test(HELD, () => {
  const held = groupOf([OWNER(10, PARKED), OWNER(11, REPLY)]);
  assert.equal(held.kind, "hold");
  const backlog = groupOf([OWNER(10, REPLY)], { items: [item(5, "Backlog")] });
  assert.deepEqual([backlog.kind, backlog.replied], ["eligible", undefined]);
});
