// Every pbi queue run, and every run a queue starts, pins dod-guard before
// anything loads it (#74): the pin is the first step of each queue's
// preflight, and of each pbi-ask and pbi-queue-alert script that loads it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const pbi = (name) => `archon-pbi-${name}/pbi-${name}.yaml`;
const QUEUES = ["refine", "build", "merge", "discovery", "follow-up", "upkeep"]
  .map((queue) => pbi(`${queue}-queue`));
const PIN = 'node "$PACK_DIR/archon-shared/scripts/dod-guard-copy.mjs" ' +
  'pin --dir="$ARTIFACTS_DIR"';
const SYNC = 'node "$PACK_DIR/archon-pbi/scripts/pack-sync.mjs" sync ' +
  '--dir="$ARTIFACTS_DIR"';
const read = (path) =>
  readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");
const indentOf = (line) => line.length - line.trimStart().length;
const startsScript = (line) =>
  line.startsWith('node "$PACK_DIR/') && line !== PIN;

// The trimmed lines indented under `lines[at]`, up to the first that is not.
function under(lines, at) {
  const depth = indentOf(lines[at]);
  const after = lines.slice(at + 1);
  const end = after.findIndex((l) => l.trim() && indentOf(l) <= depth);
  const block = end < 0 ? after : after.slice(0, end);
  return block.map((l) => l.trim()).filter(Boolean);
}

// Each `bash: |` script in `text`, as its trimmed lines.
function scriptsOf(text) {
  const lines = text.split("\n");
  const bash = (line) => line.trim() === "bash: |";
  return lines.flatMap((line, at) => (bash(line) ? [under(lines, at)] : []));
}

test("E2: each pbi queue's preflight pins dod-guard before anything", () => {
  for (const queue of QUEUES) {
    const text = read(queue);
    const at = text.indexOf("- id: preflight\n");
    assert.ok(at >= 0, `${queue} has no preflight`);
    const [strict, pin, sync, check] = scriptsOf(text.slice(at))[0];
    assert.equal(strict, "set -euo pipefail", queue);
    assert.equal(pin, PIN, `${queue}: the pin runs before anything reads`);
    // pack-sync's alert loads ask.mjs, which loads dod-guard, so it comes
    // after the pin, and before the preflight check reads the rest of the pack.
    assert.equal(sync, SYNC, `${queue}: the pack sync runs right after the pin`);
    assert.match(check, / preflight /u, queue);
  }
});

test("E1: pbi-ask and pbi-queue-alert pin before they load dod-guard", () => {
  for (const path of [pbi("ask"), pbi("queue-alert")]) {
    const loaders = scriptsOf(read(path)).filter((s) => s.some(startsScript));
    assert.ok(loaders.length > 0, `${path} starts no pack script`);
    for (const script of loaders) {
      const where = `${path}: ${script.join("; ")}`;
      assert.equal(script[0], "set -e", `goes on after a failed pin: ${where}`);
      const pin = script.indexOf(PIN);
      assert.ok(pin >= 0 && pin < script.findIndex(startsScript), where);
    }
  }
});
