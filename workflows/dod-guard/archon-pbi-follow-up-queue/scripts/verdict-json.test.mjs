import assert from "node:assert/strict";
import { test } from "node:test";
import { checkVerdicts } from "./verdicts.mjs";

function check(output, evidence) {
  const queue = { followUps: [{ issue: 121 }] };
  const ran = new Map([[121, { exit: 0, timedOut: false, error: "" }]]);
  const outputs = new Map([[121, output]]);
  const verdict = { issue: 121, verdict: "shown", evidence, reason: "complete output" };
  return checkVerdicts(queue, { ran, outputs }, [verdict]);
}

test("#208: a real JSON-escaped newline separates complete words, not the letter n", () => {
  const json = JSON.stringify({
    window: { complete: true, runsRead: 904 }, error: "[stderr]\ncleanup.mjs: 1 worktree failed",
  });
  const evidence = '"window":{"complete":true,"runsRead":904}\n[...]\ncleanup.mjs: 1 worktree failed';
  const excerpts = (output, evidence) => check(output, evidence);
  assert.deepEqual(excerpts(json, evidence), []);
  assert.match(excerpts(json.replace("cleanup.mjs", "precleanup.mjs"), evidence)[0], /not in its command's output/u);
  const literal = JSON.stringify({ error: "[stderr]\\ncleanup.mjs: 1 worktree failed" });
  assert.match(excerpts(literal, "cleanup.mjs: 1 worktree failed")[0], /not in its command's output/u);
  const plain = "[stderr]\\ncleanup.mjs: 1 worktree failed";
  assert.match(excerpts(plain, "cleanup.mjs: 1 worktree failed")[0], /not in its command's output/u);
});

test("#256: reversed JSON workflow rows still fail; the source-ordered revision passes", () => {
  const merge = { workflow: "pbi-merge-work", binding: "operator-start", runs: 18, completed: 9, failed: 4 };
  const build = { workflow: "pbi-build-work", binding: "operator-start", runs: 10, completed: 6, failed: 0 };
  const output = JSON.stringify({ workflows: [merge, build] });
  const evidence = (first, second) => [JSON.stringify(first), JSON.stringify(second)].join("\n[...]\n");
  const excerpts = (evidence) => check(output, evidence);
  assert.match(excerpts(evidence(build, merge))[0], /not in its command's output/u);
  assert.deepEqual(excerpts(evidence(merge, build)), []);
});
