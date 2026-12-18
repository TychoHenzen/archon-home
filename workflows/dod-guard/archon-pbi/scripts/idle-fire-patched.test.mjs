// The two ways a fire that could patch the saved snapshot reads the whole Project instead (#168), and what an
// idle fire that did patch it leaves for the next one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fire } from "./testing/idle-fire.mjs";
import { HOUR } from "./testing/idle-github.mjs";
import { happen } from "./testing/idle-happen.mjs";
import { finished, REPO } from "./testing/idle-rows.mjs";
import { gated, open, REFINED_BODY, started } from "./testing/idle-worlds.mjs";
import { MAX_AGE_MS, readStored } from "./unchanged.mjs";

const REVIEW = "## Review\n\nNo findings.";
// Three finished roots and a refined Todo root: no root waits for the merge queue, so its fire finds nothing.
const quiet = () => [...finished(3), open(50, "Todo", { issue: { body: REFINED_BODY } })];
const fields = (hub) => hub.calls.splice(0).filter((call) => call.includes("fragment Fields")).length;

test("Keeps: the merge queue reads the whole Project, and applies, when a patch leaves closes to apply", (t) => {
  const { hub, store } = started(t, quiet(), "merge");
  happen.comment(hub, 50, REVIEW);
  hub.state.pending = 1;
  assert.equal(fire(t, "merge", hub, store).picked.state, "idle");
  assert.equal(hub.taken.length, 2, "the changed issue's patch left one close to apply");
  assert.equal(hub.taken.at(-1).apply, true);
});

test("Keeps: the merge queue ends idle on a patch that leaves no closes to apply", (t) => {
  const { hub, store } = started(t, quiet(), "merge");
  happen.comment(hub, 50, REVIEW);
  assert.equal(fire(t, "merge", hub, store).picked.state, "idle");
  assert.equal(hub.taken.length, 1);
  assert.equal(fields(hub), 1, "the changed issue was read again");
});

test("a failed read of the changed issues costs the fire a whole read, never a decision on the old snapshot", (t) => {
  const { hub, store } = started(t, gated());
  happen.comment(hub, 50, REVIEW);
  const failing = {
    details: () => {
      throw new Error("HTTP 502");
    },
  };
  assert.equal(fire(t, "build", hub, store, failing).picked.state, "idle");
  assert.equal(hub.taken.length, 2);
  const saved = readStored(store, REPO).snapshot.issues;
  assert.equal(saved.find(({ number }) => number === 50).comments.length, 1);
});

test("an idle fire that read a changed issue saves the patched snapshot, so the next reads nothing of it", (t) => {
  const { hub, store } = started(t, gated());
  const first = readStored(store, REPO);
  happen.comment(hub, 50, REVIEW);
  hub.state.now += HOUR / 2;
  assert.equal(fire(t, "build", hub, store).picked.state, "idle");
  assert.equal(fields(hub), 1);

  const saved = readStored(store, REPO);
  assert.notDeepEqual(saved.fingerprint, first.fingerprint);
  assert.equal(saved.at, first.at, "the issues it did not read are no newer than before");
  assert.equal(saved.snapshot.issues.find(({ number }) => number === 50).comments.length, 1);

  hub.state.now += HOUR / 2;
  assert.equal(fire(t, "build", hub, store).picked.state, "idle");
  assert.equal(fields(hub), 0, "the issue that changed is not read again");
  assert.equal(hub.taken.length, 1);

  hub.state.now = Date.parse(first.at) + MAX_AGE_MS;
  fire(t, "build", hub, store);
  assert.equal(fields(hub), 1, "two hours after the whole read, every active issue is read again");
});

test("an idle fire that read every active issue again for the snapshot's age saves it as new", (t) => {
  const { hub, store } = started(t, gated());
  hub.state.now += MAX_AGE_MS + HOUR;
  assert.equal(fire(t, "build", hub, store).picked.state, "idle");
  assert.equal(fields(hub), 1);
  assert.equal(readStored(store, REPO).at, new Date(hub.state.now).toISOString());

  hub.state.now += HOUR;
  assert.equal(fire(t, "build", hub, store).picked.state, "idle");
  assert.equal(fields(hub), 0, "an hour on, the active issues are not read again");
  assert.equal(hub.taken.length, 1);
});
