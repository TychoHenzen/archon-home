import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const definition = new URL("../../archon-pbi-step/pbi-step.yaml", import.meta.url);
const workflow = readFileSync(definition, "utf8").replaceAll("\r\n", "\n");

function nodeBody(id) {
  const block = workflow.split(`  - id: ${id}\n`)[1]?.split(/\n  - id: /u)[0];
  assert.ok(block, `missing workflow node ${id}`);
  return block;
}

test("only deterministic assessment nodes describe GitHub's verified head", () => {
  assert.doesNotMatch(nodeBody("assess-session"), /^\s+head_sha:/mu);
  for (const id of ["assess-read", "assess", "pick"]) {
    assert.match(nodeBody(id), /^\s+head_sha:/mu, `missing trusted head in ${id}`);
  }
});
