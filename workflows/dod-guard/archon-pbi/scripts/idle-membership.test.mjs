import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fire } from "./testing/idle-fire.mjs";
import { happen } from "./testing/idle-happen.mjs";
import { parked, REPO } from "./testing/idle-rows.mjs";
import { open, started } from "./testing/idle-worlds.mjs";
import { readStored } from "./unchanged.mjs";

for (const queue of ["merge", "build"]) {
  test(`${queue} cannot hide new Backlog work from the next refine fire after a patch`, (t) => {
    const { hub, store } = started(t, parked(25), queue);
    const saved = readStored(store, REPO);
    hub.state.issues = [...hub.state.issues, open(250, "Backlog")];
    happen.block(hub, 1001, { number: 250, state: "open" });
    const idle = fire(t, queue, hub, store).picked;
    assert.equal(idle.state, "idle");
    // The queue can skip the new Backlog item, but cannot publish its new
    // watch paired with a snapshot that doesn't have it.
    const afterIdle = readStored(store, REPO);
    assert.equal(fire(t, "refine", hub, store).picked.issue, 250);
    assert.deepEqual(afterIdle, saved);
    assert.equal(hub.taken.length, 2);
    assert.ok(readStored(store, REPO).snapshot.issues.some(({ number }) => number === 250));
  });
}

test("a previously poisoned unversioned shared cache costs one fresh read", (t) => {
  const { hub, store } = started(t, parked(25), "merge");
  const entry = readStored(store, REPO);
  hub.state.issues = [...hub.state.issues, open(250, "Backlog")];
  const { version: _old, ...legacy } = entry;
  writeFileSync(join(store, "o__r.json"), JSON.stringify(legacy));
  assert.equal(readStored(store, REPO), null);
  assert.equal(fire(t, "refine", hub, store).picked.issue, 250);
  assert.equal(hub.taken.length, 2);
});
