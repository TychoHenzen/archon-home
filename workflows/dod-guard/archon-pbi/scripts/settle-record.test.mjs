// #206: settle takes away the record of the step a checkout began (open-step.mjs)
// once it has kept what the stage left, so a resumed run reads a record only
// from a step that never settled.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { beginStep } from "./open-step.mjs";
import { taskRepo } from "./testing/pbi-cli.mjs";
import { pbiIn, pick } from "./testing/pbi-run.mjs";

const RECORD = "open-step.json";
const BLOCKED = { outcome: "blocked", blocked: "The handoff is stale.", unblocks_when: "Rebuild it.", summary: "s" };

// Settles a blocked submit-draft-pr step on a checkout that holds a record,
// with leftovers in it when `dirty`. The checkout has no remote, so GitHub
// cannot take a save.
function settleWithRecord(t, { dirty }) {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "settle-record-");
  beginStep(dir, { issue: 3, owner: "submit-draft-pr", branch: "codex/3-x" });
  if (dirty) {
    writeFileSync(join(repo, "a.txt"), "half done\n");
  }
  const step = join(dir, "step.json");
  writeFileSync(step, JSON.stringify({ pick: pick("submit-draft-pr"), submit: { ...BLOCKED, question: "" } }));
  const args = ["settle", "--queue=build", `--step=${step}`, `--history=${join(dir, "history.json")}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  return { dir, result: pbiIn([...args, "--repository=o/r", `--repo=${repo}`], repo, env) };
}

test("settle takes the record of the step it settled away, so a resumed run finds no unfinished step", (t) => {
  const { dir, result } = settleWithRecord(t, { dirty: false });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(dir, RECORD)), false);
});

test("settle keeps the record when it cannot save what the stage left, so the next switch still can", (t) => {
  const { dir, result } = settleWithRecord(t, { dirty: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /origin/u);
  assert.equal(existsSync(join(dir, RECORD)), true);
});
