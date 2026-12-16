// Which dod-guard a script reads: a pbi queue run's pinned export, and the
// owner's own checkout for every other run and for the tests (#74).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { PIN_FILE } from "./dod-guard-copy.mjs";
import { OWNER_DOD_GUARD, pinnedRoot, rootOf } from "./dod-guard.mjs";
import { scratch } from "./testing.mjs";
import { OWNER_CHECKOUT, watchLoads } from "./testing/watch-loads.mjs";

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

// Keeps (#143): the reports no longer load dod-guard, but every other script
// of a pinned run still does, from the pin and from nowhere else. The pin here
// is a real folder with one module that only this copy holds, so the script
// can print what it loaded.
test("a pinned run loads dod-guard's modules from its pinned copy, and none from the owner's checkout", (t) => {
  const run = scratch(t, "run-");
  const root = join(scratch(t, "export-"), "plugins", "dod-guard").replaceAll("\\", "/");
  mkdirSync(join(root, "lib"), { recursive: true });
  writeFileSync(join(root, "lib", "probe.mjs"), 'export const copy = "the pinned copy";\n');
  writeFileSync(join(run, PIN_FILE), JSON.stringify({ commit: "0123456789abcdef", root }));
  const loader = pathToFileURL(join(import.meta.dirname, "dod-guard.mjs")).href;
  const script = join(scratch(t, "probe-"), "probe.mjs");
  const load = 'console.log((await importDodGuard("lib", "probe.mjs")).copy);';
  writeFileSync(script, `import { importDodGuard } from "${loader}";\n${load}\n`);

  const watch = watchLoads(t, OWNER_CHECKOUT);
  const ran = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, ...watch.env, ARTIFACTS_DIR: run },
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout.trim(), "the pinned copy");
  assert.deepEqual(watch.loaded(), []);
});
