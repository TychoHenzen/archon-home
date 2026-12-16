// What the tests of the pbi commands share: pbi.mjs run as a node runs it
// with its run's environment, and Archon's run log with one node that the
// provider's usage limit stopped. testing/pbi-cli.mjs has the checkout on a
// task branch and the calls that need no environment.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";

export const PBI = fileURLToPath(new URL("../pbi.mjs", import.meta.url));

export const pick = (owner) => ({ owner, issue: 3, blocked: "", unblocks_when: "" });

const RUN = "run-1";

// Archon's run log, as LOG_DIR and WORKFLOW_ID name it, with one node the
// provider's usage limit stopped.
export function limitedRun(t) {
  const logs = scratch(t, "pbi-logs-");
  const failure = { class: "quota_exhausted", resetAt: "2026-11-23T19:10:00.000Z", evidence: "out of credits" };
  const lines = [
    { type: "workflow_start", workflow_name: "pbi-build-queue" },
    { type: "node_error", step: "task__task-small", execution: { lifecycle: { status: "failed", providerFailure: failure } } },
  ];
  writeFileSync(join(logs, `${RUN}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  return { ...process.env, LOG_DIR: logs, WORKFLOW_ID: RUN };
}

export function pbiIn(args, cwd, env) {
  return spawnSync(process.execPath, [PBI, ...args], { cwd, encoding: "utf8", env });
}
