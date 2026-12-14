// The task record node reads an attempt's report from a file in the task
// folder (archon-home #123), so a report over 40,000 characters still records
// the task's result instead of failing with "Argument list too long" (Windows
// refuses a command line over 32,767 characters). The test runs the node's own
// bash text from the workflow (testing/nodes.mjs).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  commitAll,
  git,
  initRepo,
  scratch,
} from "../../archon-shared/scripts/testing.mjs";
import { newState, planOf } from "./tasks.mjs";
import { over40k, TASK } from "./testing/long-output.mjs";
import { quoted, runNode, spilled } from "./testing/nodes.mjs";

const PLAN = "## Step plan: task-1\n";

// E4
test("the task record node records a 40,000-character report", (t) => {
  const repo = initRepo(t, "node-record-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/3-x"]);
  const tasks = scratch(t, "node-record-tasks-");
  const plan = `${PLAN}Commit: fix: change a (#3)\nFile: a.txt\n`;
  writeFileSync(join(tasks, "task-1.md"), plan);
  const state = newState({
    issue: 3,
    branch: "codex/3-x",
    tasks: [planOf("task-1", PLAN)],
  });
  writeFileSync(join(tasks, "state.json"), JSON.stringify(state));
  writeFileSync(join(repo, "a.txt"), "two\n");
  const summary = over40k(
    "Changed a.txt and checked the gate after every edit. ",
  );
  const report = JSON.stringify({ outcome: "done", summary });
  const run = runNode({
    file: TASK,
    id: "record",
    dir: scratch(t, "node-record-run-"),
    cwd: repo,
    substitutions: {
      "$INPUTS.dir": quoted(tasks.replaceAll("\\", "/")),
      "$next.output.task": quoted("task-1"),
      "$next.output.model": quoted("small"),
      "$attempt.output": spilled(report, join(tasks, "report.txt")),
    },
  });
  assert.equal(run.status, 0, run.stderr);
  const recorded = { task: "task-1", outcome: "done", problem: "" };
  assert.deepEqual(JSON.parse(run.stdout), recorded);
  const saved = JSON.parse(readFileSync(join(tasks, "state.json"), "utf8"));
  const [task] = saved.tasks;
  assert.deepEqual([task.done, task.attempts[0].summary], [true, summary]);
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "fix: change a (#3)");
});
