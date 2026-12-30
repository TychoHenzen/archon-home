import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { queuePath, verdictsPath } from "./run-files.mjs";
import { dueFollowUp, prepare, SIX_RUNS } from "./testing/apply-fixtures.mjs";
import { validateCommand } from "./verdict-files.mjs";

test("deterministic preflight rejects reversed evidence, accepts one literal revision, and never writes artifacts", (t) => {
  const { dir, followUps } = prepare(t, dueFollowUp(SIX_RUNS));
  writeFileSync(queuePath(dir), JSON.stringify({ followUps }));
  const verdict = { issue: 121, verdict: "shown", reason: "six working runs with no timeouts" };
  const write = (evidence) => writeFileSync(verdictsPath(dir), JSON.stringify({ verdicts: [{ ...verdict, evidence }] }));
  write("pick timeouts: 0\n[...]\nworking runs: 6");
  const first = readFileSync(verdictsPath(dir), "utf8");
  const invalid = JSON.parse(validateCommand({ dir }));
  assert.equal(invalid.valid, false);
  assert.match(invalid.problems, /#121.*word for word/u);
  assert.equal(readFileSync(verdictsPath(dir), "utf8"), first);
  write("working runs: 6\n[...]\npick timeouts: 0");
  assert.deepEqual(JSON.parse(validateCommand({ dir })), { valid: true, problems: "" });
});
