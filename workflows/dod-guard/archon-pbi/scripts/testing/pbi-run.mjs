// What the tests of the pbi commands share: pbi.mjs run as a node runs it, a
// checkout on a task branch, and Archon's run log with one node that the
// provider's usage limit stopped.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { newState, planOf } from "../tasks.mjs";

export const PBI = fileURLToPath(new URL("../pbi.mjs", import.meta.url));

export const pick = (owner) => ({ owner, issue: 3, blocked: "", unblocks_when: "" });

export function pbi(args, cwd) {
  return spawnSync(process.execPath, [PBI, ...args], { cwd, encoding: "utf8" });
}

export function taskRepo(t) {
  const repo = initRepo(t, "pbi-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/3-x"]);
  const dir = scratch(t, "pbi-tasks-");
  writeFileSync(join(dir, "task-1.md"), "## Step plan: task-1\nCommit: fix: change a (#3)\nFile: a.txt\n");
  const state = newState({ issue: 3, branch: "codex/3-x", tasks: [planOf("task-1", "## Step plan: task-1\n")] });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { repo, dir };
}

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
