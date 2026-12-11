// Every pbi queue run reads dod-guard only from the export its preflight
// pinned (#74): the pin is the preflight's first step, every session and
// included workflow is handed that root, and no queue prompt names the
// owner's own checkout. Archon's validator does not notice a command that
// reads $INPUTS.dod_guard without being passed it, so these checks do.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { OWNER_DOD_GUARD } from "../../archon-shared/scripts/dod-guard.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const QUEUES = ["refine", "build", "merge", "discovery", "upkeep"].map((q) => `archon-pbi-${q}-queue/pbi-${q}-queue.yaml`);
const INCLUDED = ["pbi-step", "pbi-task", "pbi-review-judge", "pbi-review-merge", "pbi-tdd-example"].map(
  (name) => `archon-${name}/${name}.yaml`,
);
const read = (path) => readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");
const indentOf = (line) => line.length - line.trimStart().length;

// The node blocks of a workflow file: each `- id:` line up to the next.
function nodesOf(text) {
  const lines = text.split("\n");
  const starts = lines.flatMap((line, index) => (/^\s*- id: /u.test(line) ? [index] : []));
  return starts.map((start, n) => {
    const block = lines.slice(start, starts[n + 1] ?? lines.length);
    return { id: block[0].trim().slice("- id: ".length), indent: indentOf(block[0]) + 2, block };
  });
}

// The entries of the mapping that `with: &name` starts, anywhere in the file.
function anchored(text, name) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trimEnd().endsWith(`with: &${name}`));
  assert.ok(start >= 0, `no with: &${name}`);
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && indentOf(line) <= indentOf(lines[start])) {
      break;
    }
    entries.push(line);
  }
  return entries;
}

// The `with:` entries of a node that runs a command or includes a workflow,
// or null for any other node.
function sessionWith(text, { indent, block }) {
  const at = (key) => block.find((line) => indentOf(line) === indent && line.trimStart().startsWith(`${key}:`));
  if (!at("command") && !at("include")) {
    return null;
  }
  const withLine = at("with");
  if (!withLine) {
    return [];
  }
  const alias = /with: \*([\w-]+)/u.exec(withLine);
  if (alias) {
    return anchored(text, alias[1]);
  }
  const from = block.indexOf(withLine);
  const entries = [];
  for (const line of block.slice(from + 1)) {
    if (line.trim() !== "" && indentOf(line) <= indent) {
      break;
    }
    entries.push(line);
  }
  return entries;
}

test("E2: every pbi queue pins dod-guard as the first step of its preflight, before any session", () => {
  for (const queue of QUEUES) {
    const preflight = nodesOf(read(queue)).find(({ id }) => id === "preflight");
    assert.ok(preflight, `${queue} has no preflight`);
    const script = preflight.block.map((line) => line.trim()).filter((line) => line !== "");
    const bash = script.indexOf("bash: |");
    assert.equal(script[bash + 1], "set -euo pipefail", queue);
    assert.equal(
      script[bash + 2],
      'node "$PACK_DIR/archon-shared/scripts/dod-guard-copy.mjs" pin --dir="$ARTIFACTS_DIR"',
      `${queue}: the pin runs before the preflight script reads anything`,
    );
    assert.match(script[bash + 3], / preflight /u, queue);
  }
});

test("E1: every session and included workflow of a pbi queue is handed the run's dod-guard root", () => {
  for (const path of [...QUEUES, ...INCLUDED]) {
    const text = read(path);
    for (const node of nodesOf(text)) {
      const entries = sessionWith(text, node);
      if (entries !== null) {
        assert.ok(
          entries.some((line) => /^\s*dod_guard: "\$(INPUTS|preflight\.output)\.dod_guard"$/u.test(line)),
          `${path}: node ${node.id} is not handed dod_guard`,
        );
      }
    }
  }
  for (const path of INCLUDED) {
    assert.match(read(path), /\ninputs:\n(?:.*\n)*? {2}dod_guard:\n/u, `${path} declares no dod_guard input`);
  }
});

test("E1: no pbi queue prompt names the owner's dod-guard checkout, and each names the run's root", () => {
  const folders = [...QUEUES, ...INCLUDED].map((path) => join(path.split("/")[0], "commands"));
  for (const folder of folders.filter((path) => existsSync(join(PACK, path)))) {
    for (const file of readdirSync(join(PACK, folder))) {
      const path = `${folder}/${file}`.replaceAll("\\", "/");
      const text = read(path);
      assert.ok(!text.includes(OWNER_DOD_GUARD), `${path} names the owner's checkout`);
      if (text.includes("archon-pbi/stage-rules.md")) {
        assert.ok(text.includes("plugin root for this run is `$INPUTS.dod_guard`"), `${path} names no plugin root`);
      }
      // A session has no ARTIFACTS_DIR of its own, so a pack script it starts
      // would read the owner's checkout unless the command passes the run's.
      for (const line of text.split("\n").filter((l) => l.includes('node "$PACK_DIR/'))) {
        assert.match(line, /ARTIFACTS_DIR="\$ARTIFACTS_DIR" node "\$PACK_DIR\//u, `${path}: ${line.trim()}`);
      }
    }
  }
  const rules = read("archon-pbi/stage-rules.md");
  assert.equal(rules.split(OWNER_DOD_GUARD).length - 1, 1, "stage-rules names the owner's checkout only as the default");
});
