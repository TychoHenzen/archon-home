// A discovery, follow-up or upkeep tick whose `archon workflow status` call exits 0
// without a usable list of live runs: busy when it printed nothing, a failed run
// with what it printed otherwise (#234).
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { collectCommand as discovery } from "../../archon-pbi-discovery-queue/scripts/collect.mjs";
import { collectCommand as followUp } from "../../archon-pbi-follow-up-queue/scripts/collect.mjs";
import { collectCommand as upkeep } from "../../archon-pbi-upkeep-queue/scripts/collect.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { liveRuns } from "./runs.mjs";

const exited = { stdout: "", stderr: "", status: 0, signal: null };
const status = (result) => () => liveRuns(".", () => ({ ...exited, ...result }));
const refusal = JSON.stringify({ ok: false, error: "database is locked" });

const asRun = (t) => {
  const before = process.env.WORKFLOW_ID ?? "";
  process.env.WORKFLOW_ID = "me";
  t.after(() => {
    process.env.WORKFLOW_ID = before;
  });
};

// Each queue's collect node, as its tick calls it with `result` as the status call.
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
    const notJson = /^Error: archon workflow status failed: its output was not JSON$/u;
    assert.throws(() => collect(dir, { stdout: "oops" }), notJson);
    const locked = /^Error: archon workflow status failed: database is locked$/u;
    assert.throws(() => collect(dir, { stdout: refusal }), locked);
  });
}
