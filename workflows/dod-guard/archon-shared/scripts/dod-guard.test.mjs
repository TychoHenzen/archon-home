// Which dod-guard a script reads: a pbi queue run's pinned export, and the
// owner's own checkout for every other run and for the tests (#74).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PIN_FILE } from "./dod-guard-copy.mjs";
import { OWNER_DOD_GUARD, pinnedRoot, rootOf } from "./dod-guard.mjs";
import { scratch } from "./testing.mjs";

function pinned(t) {
  const dir = scratch(t, "run-");
  const root = "C:/Users/x/.archon/dod-guard/commits/0123456789ab/plugins/dod-guard";
  writeFileSync(join(dir, PIN_FILE), JSON.stringify({ commit: "0123456789abcdef", root }));
  return { dir, root };
}

test("a queue run's scripts read the export its preflight pinned", (t) => {
  const { dir, root } = pinned(t);
  assert.equal(rootOf({ ARTIFACTS_DIR: dir }), root);
  assert.equal(pinnedRoot({ ARTIFACTS_DIR: dir }), root);
});

test("a run with no pin, such as a workflow the owner starts by hand, reads the owner's checkout", (t) => {
  assert.equal(rootOf({ ARTIFACTS_DIR: scratch(t, "run-") }), OWNER_DOD_GUARD);
  assert.equal(rootOf({}), OWNER_DOD_GUARD);
});

test("a queue preflight with no pin fails instead of handing its sessions the owner's checkout", (t) => {
  assert.throws(() => pinnedRoot({ ARTIFACTS_DIR: scratch(t, "run-") }), /this run has no dod-guard pin/u);
  assert.throws(() => pinnedRoot({}), /this run has no dod-guard pin/u);
});
