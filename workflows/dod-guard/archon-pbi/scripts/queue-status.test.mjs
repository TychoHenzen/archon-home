// A discovery, follow-up or upkeep tick whose `archon workflow status` call ends
// without printing anything is busy as the pick is, and any other failure of
// that call fails its run (#231, runs.mjs busyReason).
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { collectCommand as discovery } from "../../archon-pbi-discovery-queue/scripts/collect.mjs";
import { collectCommand as followUp } from "../../archon-pbi-follow-up-queue/scripts/collect.mjs";
import { collectCommand as upkeep } from "../../archon-pbi-upkeep-queue/scripts/collect.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { liveRuns } from "./runs.mjs";

// A status call as spawnSync reports it, read through liveRuns.
const ended = { stdout: "", stderr: "", status: 0, signal: null };
const status = (result) => () => liveRuns(".", () => ({ ...ended, ...result }));

// Each queue's collect node, as its tick calls it with `result` as the status call.
const QUEUES = {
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

// Each tick runs as the run "me", which Archon names in WORKFLOW_ID.
const asRun = (t) => {
  const before = process.env.WORKFLOW_ID ?? "";
  process.env.WORKFLOW_ID = "me";
  t.after(() => {
    process.env.WORKFLOW_ID = before;
  });
};

for (const [workflow, collect] of Object.entries(QUEUES)) {
  test(`${workflow}: a status command that exits without output ends the tick busy`, (t) => {
    asRun(t);
    const dir = scratch(t, "queue-status-");
    const chosen = JSON.parse(collect(dir, { status: 3221226505 }));
    assert.deepEqual([chosen.state, chosen.count], ["busy", 0]);
    assert.match(chosen.reason, /^archon workflow status ended with exit code 3221226505 and printed nothing, /u);
    assert.match(chosen.reason, new RegExp(`whether ${workflow} is running`, "u"));
  });

  test(`${workflow}: a status command that prints a message still fails the run`, (t) => {
    asRun(t);
    const dir = scratch(t, "queue-status-");
    const message = "archon workflow status ended with exit code 1: error: database is locked";
    assert.throws(() => collect(dir, { status: 1, stderr: "error: database is locked\n" }), { message });
  });

  test(`${workflow}: a live run of the same queue still ends the tick busy naming that run`, (t) => {
    asRun(t);
    const dir = scratch(t, "queue-status-");
    const runs = [
      { id: "me", workflow_name: workflow, status: "running" },
      { id: "other", workflow_name: workflow, status: "running" },
    ];
    const chosen = JSON.parse(collect(dir, { stdout: JSON.stringify({ runs }) }));
    assert.deepEqual([chosen.state, chosen.reason], ["busy", `${workflow} is already running (other)`]);
  });
}
