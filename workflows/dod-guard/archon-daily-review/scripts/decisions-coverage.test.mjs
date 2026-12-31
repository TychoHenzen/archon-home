import assert from "node:assert/strict";
import { test } from "node:test";
import { actionProblems, shapeProblems } from "./decisions.mjs";
import { cancel, decisionsOf, digestOf, OPEN_ID, retired, unpark } from "./testing/fakes.mjs";

test("incomplete coverage refuses actions that need the unread evidence", () => {
  const digest = digestOf({
    window: { complete: false },
    openRead: { complete: false },
    parkRead: { complete: false },
    parks: [{ repository: "o/r", issue: 9, comment: 1 }],
    open: [retired(OPEN_ID)],
  });
  const file = {
    kind: "file",
    repository: "o/pack",
    key: "k-1",
    title: "title",
    idea: "idea",
    context: "context",
    reason: "reason",
  };
  const owner = [{ repository: "o/r", issue: 9, question: "q", recommended: "a", why: "w" }];

  assert.match(actionProblems(file, digest, new Set())[0], /run-window coverage is incomplete/u);
  assert.match(
    actionProblems(unpark({ type: "answered", comment: 1 }), digest, new Set())[0],
    /park coverage is incomplete/u,
  );
  assert.match(actionProblems(cancel(OPEN_ID), digest, new Set())[0], /open-run coverage is incomplete/u);
  assert.match(shapeProblems(digest, decisionsOf([], { owner }))[0], /park coverage is incomplete/u);
});
