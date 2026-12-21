// A saved snapshot that is two hours old (#168): the fire reads every active issue again in one query and
// never the whole Project, so a sub-issue or a blocker linked since, which updates neither issue, is seen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./queue.mjs";
import { fire } from "./testing/idle-fire.mjs";
import { HOUR, readsOf } from "./testing/idle-github.mjs";
import { happen } from "./testing/idle-happen.mjs";
import { finished, REPO, snapshotOf } from "./testing/idle-rows.mjs";
import { annotated, BUDGET, gated, open, REFINED_BODY, started } from "./testing/idle-worlds.mjs";
import { MAX_AGE_MS } from "./unchanged.mjs";

const LATE = MAX_AGE_MS + HOUR;

test("E2: a snapshot over two hours old that finds nothing to do reads no whole Project, in under 10 requests", (t) => {
  const { hub, store } = started(t, gated());
  hub.state.now += LATE;
  assert.equal(fire(t, "build", hub, store).picked.state, "idle");
  assert.equal(hub.taken.length, 1);
  const reads = hub.calls.filter((call) => call.includes("fragment Fields"));
  assert.equal(reads.length, 1, "every active issue is read again in one query");
  for (const number of [101, 102, 103, 50, 60]) {
    assert.match(reads[0], new RegExp(`i${number}: issue`, "u"));
  }
  assert.doesNotMatch(reads[0], /i[123]: issue/u, "a Done issue is not read");
  assert.ok(readsOf(hub) < BUDGET);
});

test("E2: a snapshot over two hours old sees a blocker linked since, without reading the whole Project", (t) => {
  const { hub, store } = started(t, gated());
  hub.state.now += LATE;
  happen.block(hub, 50, { number: 60, state: "open" });
  const { dir, picked } = fire(t, "build", hub, store);

  assert.equal(picked.state, "idle");
  assert.equal(hub.taken.length, 1);
  assert.ok(readsOf(hub) < BUDGET);
  const blockers = annotated(dir).issues.find(({ number }) => number === 50).blockedBy;
  assert.deepEqual(blockers, [{ repository: REPO, number: 60, state: "open" }]);
  assert.deepEqual(annotated(dir), snapshotOf(hub.state.issues));
});

test("E2: a snapshot over two hours old sees a sub-issue linked since, without reading the whole Project", (t) => {
  const { hub, store } = started(t, [...gated(), open(70, "Backlog")]);
  hub.state.now += LATE;
  happen.adopt(hub, 70, 60);
  const { dir, picked } = fire(t, "build", hub, store);

  assert.equal(picked.state, "idle");
  assert.equal(hub.taken.length, 1);
  assert.ok(readsOf(hub) < BUDGET);
  const taken = annotated(dir);
  assert.deepEqual(taken.issues.find(({ number }) => number === 60).children, [{ repository: REPO, number: 70 }]);
  assert.deepEqual(taken.issues.find(({ number }) => number === 70).parent, { repository: REPO, number: 60 });
  assert.deepEqual(taken, snapshotOf(hub.state.issues));
  assert.deepEqual(classify(taken).missingEvidence, [], "the patched snapshot classifies as a whole read's does");
});

test("Keeps: a blocker unlinked since the snapshot gives the build queue work, and the fire sees it", (t) => {
  const blocker = { repository: REPO, number: 60, state: "open" };
  const blocked = open(50, "Todo", { issue: { body: REFINED_BODY, blockedBy: [blocker] } });
  const { hub, store, picked } = started(t, [...gated().slice(0, 3), blocked, open(60, "Backlog")]);
  assert.equal(picked.state, "idle");

  // Unlinking updates neither issue, so the change query reads as it did.
  happen.unblock(hub, 50);
  hub.state.now += HOUR / 2;
  assert.equal(fire(t, "build", hub, store).picked.issue, 50);
  assert.equal(hub.taken.length, 2);
});
test("Keeps: a sub-issue linked since the snapshot gives the build queue work, and the fire sees it", (t) => {
  // Root 5 is in flight on a branch with no pull request and waits for #6, so no other Todo root starts.
  const waits = { repository: REPO, number: 6, state: "open" };
  const flying = open(5, "Todo", { branch: true, issue: { body: REFINED_BODY, blockedBy: [waits] } });
  const rows = [...finished(3), flying, open(6, "Backlog"), open(7, "Todo", { issue: { body: REFINED_BODY } })];
  const { hub, store, picked } = started(t, rows);
  assert.equal(picked.state, "idle");
  // Linking #7 under #6 updates neither issue, so only the sub-issue count of #6 in the watch shows it.
  // A root that a root in flight waits for, through a sub-issue, is one the build queue starts.
  happen.adopt(hub, 7, 6);
  hub.state.now += HOUR / 2;
  assert.equal(fire(t, "build", hub, store).picked.issue, 7);
  assert.equal(hub.taken.length, 2);
});
