// A pick whose `archon workflow status` call ends without printing anything is
// busy, and any other failure of that call fails the run (#231).
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { choose } from "./pbi-pick.mjs";
import { liveRuns } from "./runs.mjs";

// A status call as spawnSync reports it, for `choose` to read through liveRuns.
const status = (result) => (cwd) => liveRuns(cwd, () => ({ stdout: "", stderr: "", status: 0, signal: null, ...result }));

const tick = (workflow, result) => ({
  options: { queue: "build", workflow, repository: "o/r", dir: "unused", pickOnly: "false", memoryMb: null },
  seams: { status: status(result) },
});

const asRun = (t) => {
  const before = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "me";
  t.after(() => {
    if (before === undefined) {
      delete process.env.WORKFLOW_ID;
    } else {
      process.env.WORKFLOW_ID = before;
    }
  });
};

test("E1: a status command that exits 3221226505 without output ends the tick busy and names the exit code", () => {
  const { options, seams } = tick("pbi-refine-queue", { status: 3221226505 });
  assert.deepEqual(choose(options, seams), {
    state: "busy",
    issue: null,
    reason:
      "archon workflow status ended with exit code 3221226505 and printed nothing, " +
      "so this tick cannot tell whether pbi-refine-queue is already running and waits for the next one",
  });
});

test("E2: a status command stopped by SIGTERM without output ends the tick busy and names the signal", () => {
  const { options, seams } = tick("pbi-build-queue", { status: null, signal: "SIGTERM" });
  const chosen = choose(options, seams);
  assert.deepEqual([chosen.state, chosen.issue], ["busy", null]);
  assert.match(chosen.reason, /^archon workflow status was stopped by SIGTERM and printed nothing,/u);
});

test("E3: a status command that exits 1 with a message fails the run, naming the exit code and the message", () => {
  const { options, seams } = tick("pbi-merge-queue", { status: 1, stderr: "error: database is locked\n" });
  assert.throws(() => choose(options, seams), { message: "archon workflow status ended with exit code 1: error: database is locked" });
});

test("E3: a message printed on stdout alone still fails the run", () => {
  const { options, seams } = tick("pbi-merge-queue", { status: 2, stdout: "not logged in\n" });
  assert.throws(() => choose(options, seams), { message: "archon workflow status ended with exit code 2: not logged in" });
});

test("E3: a status command stopped by a signal after it printed a message fails the run, naming the signal", () => {
  const { options, seams } = tick("pbi-merge-queue", { status: null, signal: "SIGKILL", stderr: "killed" });
  assert.throws(() => choose(options, seams), { message: "archon workflow status was stopped by SIGKILL: killed" });
});

test("E4: a status command that cannot start fails the run with the start failure and its reason", () => {
  const error = Object.assign(new Error("spawn archon ENOENT"), { code: "ENOENT" });
  const { options, seams } = tick("pbi-discovery-queue", { error, status: null });
  assert.throws(() => choose(options, seams), { message: "archon workflow status could not be started: spawn archon ENOENT" });
});

test("Keeps: a live run of the same queue still ends the tick busy naming that run", (t) => {
  asRun(t);
  const runs = [
    { id: "me", workflow_name: "pbi-build-queue", status: "running" },
    { id: "other", workflow_name: "pbi-build-queue", status: "running" },
  ];
  const { options, seams } = tick("pbi-build-queue", { stdout: JSON.stringify({ runs }) });
  assert.deepEqual(choose(options, seams), { state: "busy", issue: null, reason: "pbi-build-queue is already running (other)" });
});

test("Keeps: a pick that cannot tell whether a run is live takes no issue", (t) => {
  asRun(t);
  for (const result of [{ status: 1, stderr: "boom" }, { status: 0, stdout: "not json" }]) {
    const { options, seams } = tick("pbi-build-queue", result);
    assert.throws(() => choose(options, seams));
  }
  for (const result of [{ status: 3221226505 }, { status: null, signal: "SIGTERM" }]) {
    const { options, seams } = tick("pbi-build-queue", result);
    assert.equal(choose(options, seams).issue, null);
  }
});
