import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { fire } from "./testing/idle-fire.mjs";
import { happen } from "./testing/idle-happen.mjs";
import { finished, REPO } from "./testing/idle-rows.mjs";
import { open, started } from "./testing/idle-worlds.mjs";
import { classify } from "./queue.mjs";
import { pickFrom } from "./pick-read.mjs";
import { readStored } from "./unchanged.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");
const park = renderParkedRecord({ blocked: "review checkout failed", unblocksWhen: "fixed checkout" });
const parked = { id: 1, author_association: "OWNER", body: park };
const advice = { id: 2, author_association: "OWNER", body: "## Why the workflow held this issue\n" };
const held = (issue = {}) => open(256, "In Progress", { pull: true, issue: { comments: [parked, advice], ...issue } });

const archivedPark = {
  author_association: "OWNER",
  body: "## Parked\n\n<!-- dod-guard-parked -->\n\nBlocked: The workflow held this issue because checkout omitted the repository name, so `gh api repos//pulls/257` returned HTTP 404 before review could start.\n",
  id: 8250573737,
};
const archivedAdvice = {
  author_association: "OWNER",
  body: "## Why the workflow held this issue\n\n<!-- pbi-hold advice -->\n\nThe next run should pass `$INPUTS.repository` to checkout, verify the head again, and post the first independent review before merging draft PR #257.\n",
  id: 8250574324,
};
const archivedPull = {
  head: { ref: "codex/256-bound-capture-subprocesses", sha: "0eeaaac9b01dabfa400106cde472778a7e9aa84f" },
  number: 257,
  state: "open",
};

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

test("the archived unparked root falls back from stale idle readiness to its open draft PR", (t) => {
  const archivedBytes = Buffer.from(JSON.stringify({ parked: archivedPark, advice: archivedAdvice, pull: archivedPull }));
  const archivedCopy = JSON.parse(archivedBytes.toString("utf8"));
  const root = open(256, "In Progress", {
    pull: true,
    issue: { comments: [archivedCopy.parked, archivedCopy.advice] },
  });
  const oldRun = started(t, [...finished(3), root], "merge");
  const fixedRun = started(t, [...finished(3), root], "merge");
  assert.equal(oldRun.picked.state, "idle");
  assert.equal(fixedRun.picked.state, "idle");
  assert.deepEqual(readStored(oldRun.store, REPO).verdicts, []);
  assert.equal(archivedCopy.pull.number, 257);
  assert.equal(archivedCopy.pull.state, "open");
  assert.equal(archivedCopy.pull.head.ref, "codex/256-bound-capture-subprocesses");

  release(oldRun.hub, [archivedCopy.advice]);
  release(fixedRun.hub, [archivedCopy.advice]);
  const patched = {
    ...readStored(oldRun.store, REPO).snapshot,
    issues: oldRun.hub.state.issues,
  };
  const legacy = pickFrom("merge", {
    classified: classify(patched, { flow: "spec", repository: REPO }),
    verdicts: new Map(),
    held: new Map(),
    preview: true,
  });
  assert.equal(legacy.state, "idle", "the pre-fix cached decision returns idle without a whole read");
  assert.equal(oldRun.hub.taken.length, 1, "the archived pre-fix decision performs zero additional whole reads");

  const fixed = fire(t, "merge", fixedRun.hub, fixedRun.store, {
    readPulls: () => [{
      number: archivedCopy.pull.number,
      isCrossRepository: false,
      reviews: { nodes: [], pageInfo: { hasNextPage: false } },
    }],
  });
  assert.equal(fixed.picked.state, "picked");
  assert.equal(fixed.picked.issue, 256);
  assert.equal(fixedRun.hub.taken.length, 2, "the corrected picker performs one whole read");
  assert.deepEqual(new Map(readStored(fixedRun.store, REPO).verdicts).get(256), {
    ready: true,
    pullRequest: 257,
    reason: "#257 is open and has no review-pr review yet",
    reviewed: false,
  });
  assert.deepEqual(archivedBytes, Buffer.from(JSON.stringify({
    parked: archivedPark,
    advice: archivedAdvice,
    pull: archivedPull,
  })), "the archived source bytes remain unchanged");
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
