// Every session and included workflow of a pbi queue is handed the run's
// dod-guard root (#74). Archon's validator does not notice a command that
// reads $INPUTS.dod_guard without being handed it, so this check does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const pbi = (name) => `archon-pbi-${name}/pbi-${name}.yaml`;
const INCLUDED = ["step", "task", "review-plan", "review-judge", "review-merge"]
  .concat("tdd-example")
  .map(pbi);
const QUEUES = ["refine", "build", "merge", "discovery", "follow-up", "upkeep"]
  .map((queue) => pbi(`${queue}-queue`));
const HANDED = /^dod_guard: "\$(INPUTS|preflight\.output)\.dod_guard"$/u;
const INPUT = /\ninputs:\n(?:.*\n)*? {2}dod_guard:\n/u;

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) =>
  readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");
const indentOf = (line) => line.length - line.trimStart().length;

// The node blocks of a workflow file: each `- id:` line up to the next.
function nodesOf(text) {
  const lines = text.split("\n");
  const starts = lines
    .flatMap((line, at) => (/^\s*- id: /u.test(line) ? [at] : []));
  return starts.map((start, n) => {
    const block = lines.slice(start, starts[n + 1]);
    const id = block[0].trim().slice("- id: ".length);
    return { id, indent: indentOf(block[0]) + 2, block };
  });
}

// True when the node runs a command or includes a workflow.
function startsSession({ indent, block }) {
  const own = block.filter((line) => indentOf(line) === indent);
  return own.some((line) => /^\s*(command|include):/u.test(line));
}

// The node whose `with:` the node's own `with: *name` aliases, or the node.
function withOwner(nodes, node) {
  const alias = /with: \*([\w-]+)/u.exec(node.block.join("\n"));
  const anchor = (line) => line.trimEnd().endsWith(`with: &${alias[1]}`);
  return alias ? nodes.find(({ block }) => block.some(anchor)) : node;
}

const handed = (owner) =>
  owner?.block.some((line) => HANDED.test(line.trim())) ?? false;

test("E1: each session of a pbi queue is handed the run's dod-guard", () => {
  for (const path of [...QUEUES, ...INCLUDED]) {
    const nodes = nodesOf(read(path));
    const unhanded = nodes.filter(startsSession)
      .filter((node) => !handed(withOwner(nodes, node)));
    assert.deepEqual(unhanded.map(({ id }) => id), [], `${path}: not handed`);
  }
  for (const path of INCLUDED) {
    assert.match(read(path), INPUT, `${path} declares no dod_guard input`);
  }
});
