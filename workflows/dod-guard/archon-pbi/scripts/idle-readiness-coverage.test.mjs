import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { fire } from "./testing/idle-fire.mjs";
import { happen } from "./testing/idle-happen.mjs";
import { finished, REPO } from "./testing/idle-rows.mjs";
import { open, started } from "./testing/idle-worlds.mjs";
import { readStored } from "./unchanged.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");
const park = renderParkedRecord({ blocked: "review checkout failed", unblocksWhen: "fixed checkout" });
const parked = { id: 1, author_association: "OWNER", body: park };
const advice = { id: 2, author_association: "OWNER", body: "## Why the workflow held this issue\n" };
const held = (issue = {}) => open(256, "In Progress", { pull: true, issue: { comments: [parked, advice], ...issue } });

// The actual #256 change was the deletion of its park, not a change to the
// open draft PR list. Keep the substantive advice and all other issue facts.
function release(hub, comments = [advice]) {
  hub.state.issues = hub.state.issues.map((row) => row.number === 256
    ? { ...row, touched: "2026-12-10T11:00:00Z", issue: { ...row.issue, comments } }
    : row);
  hub.state.changed = "2026-12-10T11:00:00Z";
}

test("an unparked in-progress root with an unchanged open PR refreshes merge readiness and is picked", (t) => {
  const { hub, store, picked } = started(t, [...finished(3), held()], "merge");
  assert.equal(picked.state, "idle");
  assert.equal(readStored(store, REPO).verdicts.length, 0);
  release(hub);
  assert.equal(fire(t, "merge", hub, store).picked.issue, 256);
  assert.equal(hub.taken.length, 2, "the incomplete cached readiness requires a whole read");
  const saved = readStored(store, REPO);
  assert.equal(new Map(saved.verdicts).get(256).ready, true);
  assert.deepEqual(saved.snapshot.issues.find(({ number }) => number === 256).comments, [advice]);
});

test("removing an obsolete park preserves a genuine dependency wait still recorded on the root", (t) => {
  const blocker = open(50, "Todo");
  const wait = renderParkedRecord({ blocked: "Waits for #50", unblocksWhen: "issue #50 closes" });
  const waiting = { id: 3, author_association: "OWNER", body: wait };
  const row = held({
    comments: [parked, advice, waiting], blockedBy: [{ number: 50, repository: REPO, state: "open" }],
  });
  const { hub, store } = started(t, [...finished(3), blocker, row], "merge");
  release(hub, [advice, waiting]);
  assert.equal(fire(t, "merge", hub, store).picked.state, "idle");
  assert.equal(hub.taken.length, 1, "unchanged readiness coverage keeps the cheap patch path");
});

test("a newly parked root drops its old readiness verdict on a whole read, without taking it", (t) => {
  const row = open(256, "In Progress", { branch: true });
  const { hub, store, picked } = started(t, [...finished(3), row], "merge");
  assert.equal(picked.state, "idle");
  assert.equal(new Map(readStored(store, REPO).verdicts).get(256).ready, false);
  happen.comment(hub, 256, park);
  assert.equal(fire(t, "merge", hub, store).picked.state, "idle");
  assert.equal(hub.taken.length, 2);
  assert.equal(readStored(store, REPO).verdicts.length, 0);
});

test("an already inconsistent saved snapshot needs a fresh readiness read even with an unchanged watch", (t) => {
  const row = open(256, "In Progress", { pull: true });
  const { hub, store } = started(t, [...finished(3), row], "merge");
  const saved = readStored(store, REPO);
  writeFileSync(join(store, "o__r.json"), JSON.stringify({ ...saved, verdicts: [] }));
  assert.equal(fire(t, "merge", hub, store).picked.issue, 256);
  assert.equal(hub.taken.length, 2);
});
