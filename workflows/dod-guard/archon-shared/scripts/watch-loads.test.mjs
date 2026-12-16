// The watcher the report tests rely on (testing/watch-loads.mjs). A test that
// finds nothing loaded from the owner's checkout proves it only when the
// watcher does list a load from the folder it watches.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { scratch } from "./testing.mjs";
import { OWNER_CHECKOUT, watchLoads } from "./testing/watch-loads.mjs";

test("the watcher lists the modules a script loads from its folder, and no others", (t) => {
  const watched = scratch(t, "watched-");
  const elsewhere = scratch(t, "elsewhere-");
  writeFileSync(join(watched, "inside.mjs"), "export const where = 'watched';\n");
  writeFileSync(join(elsewhere, "outside.mjs"), "export const where = 'elsewhere';\n");
  const inside = pathToFileURL(join(watched, "inside.mjs")).href;
  const script = join(elsewhere, "main.mjs");
  writeFileSync(script, `await import(${JSON.stringify(inside)});\nawait import("./outside.mjs");\n`);

  const run = (folder) => {
    const watch = watchLoads(t, folder);
    const result = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, ...watch.env } });
    assert.equal(result.status, 0, result.stderr);
    return watch.loaded().map((url) => basename(url));
  };
  assert.deepEqual(run(watched), ["inside.mjs"]);
  assert.deepEqual(run(join(elsewhere, "empty")), []);
});

test("the watcher names the owner's whole dod-guard checkout, not only its plugin folder", () => {
  assert.equal(OWNER_CHECKOUT, "C:/Users/siriu/mcp-servers/dod-guard");
});
