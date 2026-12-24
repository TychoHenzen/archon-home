// #267: run-list.mjs and live-runs.mjs say they load nothing of dod-guard, so a
// node that only needs the live runs never falls back to the owner's checkout
// (dod-guard.mjs). The test follows each module's imports and fails on a path
// that reaches a module that loads dod-guard.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The modules that load dod-guard at import, or give it to a module that does.
const LOADS_DOD_GUARD = new Set(["dod-guard.mjs", "gh-read.mjs", "backlog.mjs"]);
const IMPORT = /^(?:import|export)\s[^;]*?from\s+"(\.[^"]+)"/gmu;

// Every file `file` imports, directly or not, as the path of the chain to it.
function reached(file, chain = [], seen = new Map()) {
  if (seen.has(file)) {
    return seen;
  }
  seen.set(file, [...chain, basename(file)]);
  const text = readFileSync(file, "utf8");
  for (const [, specifier] of text.matchAll(IMPORT)) {
    reached(resolve(dirname(file), specifier), seen.get(file), seen);
  }
  return seen;
}

for (const name of ["run-list.mjs", "live-runs.mjs"]) {
  test(`${name} reaches no module that loads dod-guard`, () => {
    const found = [...reached(fileURLToPath(new URL(`./${name}`, import.meta.url))).values()];
    const loading = found.filter((chain) => LOADS_DOD_GUARD.has(chain.at(-1)));
    assert.deepEqual(loading.map((chain) => chain.join(" -> ")), []);
  });
}
