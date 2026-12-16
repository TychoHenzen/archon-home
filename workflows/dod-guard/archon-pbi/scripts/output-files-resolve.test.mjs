// The keep-resolve node of a step run hands the resolver's answer to the act
// step through a file (archon-home #123), so the answer reaches act exactly as
// written. The test runs the node's own bash text from the workflow
// (testing/nodes.mjs) on an answer over 40,000 characters.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { artifacts, over40k, STEP } from "./testing/long-output.mjs";
import { quoted, runNode, runScript, spilled } from "./testing/nodes.mjs";

// E3
test("keep-resolve writes a 40,000-character answer byte for byte", (t) => {
  const dir = artifacts(t, "pbi");
  const reason = over40k(
    "Wait  for   the render check *  to pass,    then   retry. ",
  );
  const answer = JSON.stringify({
    act: "hold",
    owner: "",
    note: "",
    waits_on: "",
    moves_to: "",
    question: "",
    reason,
  });
  assert.ok(answer.length > 40_000);
  // A file for the glob to find, since a `*` that matches nothing stays a `*`.
  writeFileSync(join(dir, "pbi", "somefile"), "x");
  const keep = (name, substitutions) => {
    const cwd = join(dir, "pbi");
    const node = { file: STEP, id: "keep-resolve", dir, cwd, substitutions };
    const run = runNode(node);
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    return readFileSync(join(dir, "pbi", "resolved.json"), "utf8");
  };
  const file = spilled(answer, join(dir, "answer.txt"));
  assert.equal(keep("spilled", { "$resolve.output": file }), answer);
  assert.equal(keep("inline", { "$resolve.output": quoted(answer) }), answer);
});

// The harness itself: the bare form keep-resolve replaced corrupts a spilled
// answer, so the test above fails on the old node.
test("a bare spilled answer loses its spaces and expands its star", (t) => {
  const dir = artifacts(t, "pbi");
  writeFileSync(join(dir, "pbi", "somefile"), "x");
  const reason = "Wait  for   the check *  to pass.";
  const answer = JSON.stringify({ reason });
  const script =
    `printf '%s' $resolve.output > "$ARTIFACTS_DIR/pbi/resolved.json"`;
  const file = spilled(answer, join(dir, "answer.txt"));
  const run = runScript({
    script,
    substitutions: { "$resolve.output": file },
    dir,
    cwd: join(dir, "pbi"),
  });
  assert.equal(run.status, 0, run.stderr);
  const written = readFileSync(join(dir, "pbi", "resolved.json"), "utf8");
  assert.notEqual(written, answer);
  assert.match(written, /somefile/u);
  assert.doesNotMatch(written, / {2}/u);
});
