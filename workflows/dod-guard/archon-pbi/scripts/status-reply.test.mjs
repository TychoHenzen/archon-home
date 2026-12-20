// A status command that exits 0 but gives no usable list of live runs: a pick
// goes busy when it printed nothing, and fails its run with what it printed when
// it printed text that is not JSON or Archon's refusal (#234).
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { collectCommand as discovery } from "../../archon-pbi-discovery-queue/scripts/collect.mjs";
import { collectCommand as followUp } from "../../archon-pbi-follow-up-queue/scripts/collect.mjs";
import { collectCommand as upkeep } from "../../archon-pbi-upkeep-queue/scripts/collect.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { choose } from "./pick-choice.mjs";
import { liveRuns } from "./runs.mjs";

// A status call as spawnSync reports it, read through liveRuns.
const exited = { stdout: "", stderr: "", status: 0, signal: null };
const status = (result) => (cwd = ".") => liveRuns(cwd, () => ({ ...exited, ...result }));

const refusal = JSON.stringify({ ok: false, error: "database is locked" });

const tick = (workflow, result) => ({
  options: { queue: "build", workflow, repository: "o/r", dir: "unused", pickOnly: "false", memoryMb: null },
  seams: { status: status(result) },
});

const asRun = (t) => {
  const before = process.env.WORKFLOW_ID ?? "";
  process.env.WORKFLOW_ID = "me";
  t.after(() => {
    process.env.WORKFLOW_ID = before;
  });
};

test("E1: exit 0 with no output ends the pick busy, saying the status command printed nothing", (t) => {
  asRun(t);
  const { options, seams } = tick("pbi-refine-queue", {});
  assert.deepEqual(choose(options, seams), {
    state: "busy",
    issue: null,
    reason:
      "archon workflow status ended with exit code 0 and printed nothing, " +
      "so this tick cannot tell whether pbi-refine-queue is running and waits for the next one",
  });
});

test("E1: exit 0 with only blank text counts as nothing", (t) => {
  asRun(t);
  const { options, seams } = tick("pbi-refine-queue", { stdout: " \n", stderr: "\n" });
  const chosen = choose(options, seams);
  assert.deepEqual([chosen.state, chosen.issue], ["busy", null]);
  assert.match(chosen.reason, /^archon workflow status ended with exit code 0 and printed nothing, /u);
});

test("E2: exit 0 with text that is not JSON fails the pick, saying the output was not JSON", (t) => {
  asRun(t);
  const { options, seams } = tick("pbi-build-queue", { stdout: "Archon is busy, try again later" });
  const message = "archon workflow status failed: its output was not JSON";
  assert.throws(() => choose(options, seams), { message });
});

test("E3: exit 0 with Archon's refusal fails the pick, giving Archon's text", (t) => {
  asRun(t);
  const { options, seams } = tick("pbi-merge-queue", { stdout: refusal });
  const message = "archon workflow status failed: database is locked";
  assert.throws(() => choose(options, seams), { message });
});

test("E3: a refusal with no error text still fails, saying ok was false", () => {
  assert.throws(status({ stdout: '{"ok": false}' }), { message: "archon workflow status failed: ok: false" });
});

test("a reply that is JSON but has no list of runs fails instead of throwing a TypeError", () => {
  assert.throws(status({ stdout: "{}" }), { message: "archon workflow status failed: its reply had no list of runs" });
});

test("the live runs of a good reply are read as before", () => {
  const runs = [{ id: "a", workflow_name: "pbi-build-queue", status: "running" }];
  assert.deepEqual(status({ stdout: JSON.stringify({ runs }) })(), runs);
});

// The other queues' collect nodes read the live runs through the same function.
const COLLECTS = {
  "pbi-discovery-queue": (dir, result) =>
    discovery(
      { repository: "o/r", dir, workflow: "pbi-discovery-queue", "waiting-limit": "5" },
      { live: status(result) },
    ),
  "pbi-follow-up-queue": (dir, result) =>
    followUp(
      { repository: "o/r", dir, workflow: "pbi-follow-up-queue", "ask-after-days": "3" },
      { live: status(result) },
    ),
  "pbi-upkeep-queue": (dir, result) =>
    upkeep({ repository: "o/r", dir, workflow: "pbi-upkeep-queue" }, status(result)),
};

for (const [workflow, collect] of Object.entries(COLLECTS)) {
  test(`${workflow}: exit 0 with no output ends the tick busy`, (t) => {
    asRun(t);
    const chosen = JSON.parse(collect(scratch(t, "status-reply-"), {}));
    assert.deepEqual([chosen.state, chosen.count], ["busy", 0]);
    assert.match(chosen.reason, /^archon workflow status ended with exit code 0 and printed nothing, /u);
  });

  test(`${workflow}: exit 0 with text that is not JSON, or a refusal, fails the run`, (t) => {
    asRun(t);
    const dir = scratch(t, "status-reply-");
    assert.throws(() => collect(dir, { stdout: "oops" }), /^Error: archon workflow status failed: its output was not JSON$/u);
    assert.throws(() => collect(dir, { stdout: refusal }), /^Error: archon workflow status failed: database is locked$/u);
  });
}
