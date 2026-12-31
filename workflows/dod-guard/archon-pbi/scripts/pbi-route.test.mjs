import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { routeOf } from "./pbi-route.mjs";
import { gateQueue } from "./testing/gate-queue.mjs";

// Root 3 waits in Backlog, so the refine queue's route sends it to refinement
// and reads the owner's pending answer for that stage. It has no follow-up.
const routeIn = (t, answerOf) => {
  const dir = scratch(t, "pbi-route-");
  const args = { queue: "refine", repository: "o/r", dir, issue: "3", history: join(dir, "history.json") };
  const pendingOf = (repository, issue) => ({ answer: answerOf(repository, issue), followUp: null });
  return routeOf(args, { queueOf: () => ({ classified: gateQueue, verdicts: new Map() }), pendingOf });
};
const ghFailure = (stderr) => Object.assign(new Error(`gh api --paginate repos/o/r/issues/3/comments?per_page=100 failed: ${stderr}`), { stderr });

test("route carries the owner's pending answer to the stage it runs", (t) => {
  const routed = routeIn(t, () => ({ id: 9, note: "The workflow asked the owner: Keep it? The owner answered: Yes." }));

  assert.deepEqual([routed.action, routed.issue, routed.answer], ["refine", 3, 9]);
  assert.match(routed.note, /The owner answered: Yes\./u);
});

test("route stops with the root still in its queue when GitHub answers 404 for its comments", (t) => {
  const routed = routeIn(t, () => {
    throw ghFailure("gh: Not Found (HTTP 404)\n");
  });

  assert.deepEqual([routed.action, routed.issue, routed.at], ["stop", 3, "refine"]);
  assert.match(routed.reason, /GitHub answered 404 for #3's comments .*Not Found \(HTTP 404\).*the next run reads it again/u);
  assert.deepEqual(Object.keys(routed).sort(), ["action", "at", "issue", "reason"]);
});

test("route still fails on a 500, or any other failed read of the answer", (t) => {
  assert.throws(
    () =>
      routeIn(t, () => {
        throw ghFailure("gh: Server Error (HTTP 500)\n");
      }),
    /failed: gh: Server Error \(HTTP 500\)/u,
  );
  assert.throws(
    () =>
      routeIn(t, () => {
        throw new Error("pendingAnswer read a comment that says HTTP 404");
      }),
    /says HTTP 404/u,
  );
});
