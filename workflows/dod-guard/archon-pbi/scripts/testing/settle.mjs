// Runs pbi.mjs settle on a checkout, for a fix-pr-review pass that stopped on
// a merge conflict (#111), and for a next-ticket stage that stopped partway
// through a task (#88).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";

const PBI = fileURLToPath(new URL("../pbi.mjs", import.meta.url));
export const BLOCKED = "The merge of main conflicts in a.txt.";

// Returns the settle run: `(repo) => the settled record`, for the joined step
// `joined` of a queue's stage. `env` is added to the environment of the run,
// which has no Archon log of its own.
function settleRun(t, { queue, joined, env }) {
  const dir = scratch(t, "settle-");
  const step = join(dir, "step.json");
  writeFileSync(step, JSON.stringify(joined));
  return (repo) => {
    const history = join(dir, "history.json");
    const flags = [`--step=${step}`, `--history=${history}`];
    flags.push("--repository=o/r", `--repo=${repo}`);
    const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...rest } = process.env;
    const args = [PBI, "settle", `--queue=${queue}`, ...flags];
    const options = { cwd: repo, encoding: "utf8", env: { ...rest, ...env } };
    const result = spawnSync(process.execPath, args, options);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
}

const NONE = { blocked: "", unblocks_when: "" };

// A fix-pr-review pass that stopped on a merge conflict.
export function stoppedFix(t, branch, env = {}) {
  const pick = { owner: "fix-pr-review", issue: 3, branch, ...NONE };
  const fix = { outcome: "blocked", blocked: BLOCKED, unblocks_when: "u" };
  const joined = { pick, fix: { ...fix, summary: "s" } };
  return settleRun(t, { queue: "merge", joined, env });
}

// Archon's run log, as LOG_DIR and WORKFLOW_ID name it, with one node that
// the provider's usage limit stopped (limit.mjs).
function limitedRun(t) {
  const logs = scratch(t, "settle-logs-");
  const failure = { class: "quota_exhausted", resetAt: "2026-11-23T19:10:00.000Z", evidence: "out of credits" };
  const status = { status: "failed", providerFailure: failure };
  const line = { type: "node_error", step: "task__task-small", execution: { lifecycle: status } };
  writeFileSync(join(logs, "run-1.jsonl"), `${JSON.stringify(line)}\n`);
  return { LOG_DIR: logs, WORKFLOW_ID: "run-1" };
}

// A next-ticket stage whose task session the provider's usage limit cut off.
export function limitedBuild(t, branch) {
  const pick = { owner: "next-ticket", issue: 3, branch, ...NONE };
  const joined = { pick, start: { outcome: "ready" }, tasks: null, finish: null };
  return settleRun(t, { queue: "build", joined, env: limitedRun(t) });
}

// A next-ticket stage whose test-first build covered every example and then
// stopped at its finish step, which reported `finish` (#137).
export function finishedTestFirst(t, branch, finish) {
  const pick = { owner: "next-ticket", issue: 3, branch, ...NONE };
  const tddState = { state: "done", blocked: "" };
  const tddStart = { outcome: "ready", summary: "s" };
  const joined = { pick, tddStart, tddState, tddFinish: finish };
  return settleRun(t, { queue: "build", joined, env: {} });
}

// A next-ticket stage whose task session stopped and reported it blocked.
export function blockedBuild(t, branch) {
  const pick = { owner: "next-ticket", issue: 3, branch, ...NONE };
  const tasks = { state: "blocked", blocked: "task-1 stopped" };
  const joined = { pick, start: { outcome: "ready" }, tasks, finish: null };
  return settleRun(t, { queue: "build", joined, env: {} });
}
