// What a fire still reads in full (#168), and what the three queues of a repository still share.
import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { fire } from "./testing/idle-fire.mjs";
import { HOUR } from "./testing/idle-github.mjs";
import { happen } from "./testing/idle-happen.mjs";
import { finished, REPO } from "./testing/idle-rows.mjs";
import { gated, open, REFINED_BODY, started } from "./testing/idle-worlds.mjs";
import { MAX_AGE_MS, readStored } from "./unchanged.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

test("Keeps: a comment edited in place, which no count shows, is seen once the snapshot is two hours old", (t) => {
  const park = renderParkedRecord({ blocked: "review-pr stopped again", unblocksWhen: "someone fixes it" });
  const comments = [{ id: 7, author_association: "OWNER", body: park }];
  const parkedRoot = open(50, "Todo", { issue: { body: REFINED_BODY, comments } });
  const { hub, store, picked } = started(t, [...finished(3), parkedRoot]);
  assert.equal(picked.state, "idle");

  happen.rewrite(hub, 50, { id: 7, body: "## Refinement decisions\n\n1. The park was resolved." });
  hub.state.now += MAX_AGE_MS - 60_000;
  assert.equal(fire(t, "build", hub, store).picked.state, "idle", "less than two hours on");
  assert.equal(hub.taken.length, 1);
  hub.state.now += 60_000;
  assert.equal(fire(t, "build", hub, store).picked.issue, 50, "two hours on");
  assert.equal(hub.taken.length, 2);
});

test("a Backlog root that joins gives the refine queue work and the build and merge queues none", (t) => {
  const { hub, store } = started(t, finished(3));
  hub.state.issues = [...hub.state.issues, open(61, "Backlog")];
  hub.state.changed = "2026-12-10T11:00:00Z";
  for (const queue of ["build", "merge"]) {
    assert.equal(fire(t, queue, hub, store).picked.state, "idle", queue);
    assert.equal(hub.taken.length, 1, `the ${queue} queue read the whole Project`);
  }
  assert.equal(fire(t, "refine", hub, store).picked.issue, 61);
  assert.equal(hub.taken.length, 2);
});

test("a Todo root that joins, or an issue that closes, is more than a patch holds: the whole Project is read", (t) => {
  const joins = (hub) => [...hub.state.issues, open(61, "Todo")];
  const closes = (hub) => hub.state.issues.map((row) => (row.number === 60 ? { ...row, state: "closed" } : row));
  for (const make of [joins, closes]) {
    const { hub, store } = started(t, gated());
    hub.state.issues = make(hub);
    hub.state.changed = "2026-12-10T11:00:00Z";
    fire(t, "build", hub, store);
    assert.equal(hub.taken.length, 2);
  }
});

test("Keeps: the three queues of a repository share one saved snapshot", (t) => {
  const { hub, store } = started(t, finished(3));
  const saved = readStored(store, REPO);
  happen.comment(hub, 1, "## Review\n\nNo findings.");
  for (const queue of ["refine", "merge", "build"]) {
    assert.equal(fire(t, queue, hub, store).picked.state, "idle", queue);
  }
  assert.equal(hub.taken.length, 1);
  assert.deepEqual(readStored(store, REPO), saved, "a fire that read nothing more saved nothing");

  // One queue's whole read is the snapshot the other two decide from.
  hub.state.issues = [...hub.state.issues, open(61, "Backlog")];
  hub.state.changed = "2026-12-10T11:00:00Z";
  assert.equal(fire(t, "refine", hub, store).picked.issue, 61);
  assert.equal(readStored(store, REPO).snapshot.issues.length, 4);
  for (const queue of ["merge", "build"]) {
    fire(t, queue, hub, store);
  }
  assert.equal(hub.taken.length, 2);
});
