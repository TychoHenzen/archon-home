// Runs pbi.mjs for the tests that drive its record and fit commands. Both read
// what the node before them wrote from a file in the run's folder (archon-home
// #123), so these helpers write that file where the node puts it.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  commitAll,
  git,
  initRepo,
  scratch,
} from "../../../archon-shared/scripts/testing.mjs";
import { newState, planOf } from "../tasks.mjs";

const PBI = fileURLToPath(new URL("../pbi.mjs", import.meta.url));
const REPORT = fileURLToPath(new URL("../pbi-report.mjs", import.meta.url));

export function pbi(args, cwd) {
  return spawnSync(process.execPath, [PBI, ...args], { cwd, encoding: "utf8" });
}

// Runs the report node's script, pbi-report.mjs, on the run folder `dir`.
export function pbiReport(dir, cwd = dir) {
  return spawnSync(process.execPath, [REPORT, "report", `--dir=${dir}`], { cwd, encoding: "utf8" });
}

// A checkout on codex/3-x with one task planned, and the task's folder.
export function taskRepo(t) {
  const repo = initRepo(t, "pbi-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/3-x"]);
  const dir = scratch(t, "pbi-tasks-");
  const plan = "## Step plan: task-1\n";
  const text = `${plan}Commit: fix: change a (#3)\nFile: a.txt\n`;
  writeFileSync(join(dir, "task-1.md"), text);
  const tasks = [planOf("task-1", plan)];
  const state = newState({ issue: 3, branch: "codex/3-x", tasks });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { repo, dir };
}

const DONE = JSON.stringify({ outcome: "done", summary: "change a" });

// Runs `pbi record` for task-1 on an attempt's report, which it writes where
// the record node puts it, in the task folder.
export function record(repo, dir, report = DONE) {
  const file = join(dir, "attempt.json");
  writeFileSync(file, report);
  return pbi([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${file}`,
  ]);
}

// Writes assess's choice of `owner` where the fit node puts it, in the run's
// folder, and returns its path.
export function assessed(cwd, owner, reason = "reviewed and clean") {
  const file = join(cwd, "assessed.json");
  const choice = {
    owner,
    pull_request: 7,
    branch: "codex/5-x",
    finding_ids: "",
    reason,
  };
  writeFileSync(file, JSON.stringify(choice));
  return file;
}

// Runs `pbi fit` on assess's choice of `owner`. `flags` are the command's own.
export function pbiFit(cwd, owner, flags) {
  const assess = `--assess=${assessed(cwd, owner)}`;
  return pbi(["fit", "--issue=5", ...flags, assess], cwd);
}
