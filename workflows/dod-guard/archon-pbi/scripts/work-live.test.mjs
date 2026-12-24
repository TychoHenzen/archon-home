// #267, E2: right before a merge queue's tick starts a worker, it asks Archon
// again for a live worker on the picked issue. A failed worker someone resumed
// after the pick is one, and the tick then starts no second worker on the issue.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { liveWorker } from "./live-holder.mjs";
import { tickCommand, workCommand } from "./pbi-work.mjs";
import { liveRuns } from "./run-list.mjs";
import { pbiReport } from "./testing/pbi-cli.mjs";

const WORKER = "pbi-merge-work";
const TICK = "tick-1";

const worker = (id, status, issue = "3", workflow = WORKER) => ({
  id,
  workflow_name: workflow,
  status,
  metadata: { inputs: { issue } },
});

// A tick folder whose pick chose issue 3 and whose work node is about to run.
function pickedTick(t) {
  const dir = join(scratch(t, "work-live-"), "pbi");
  mkdirSync(dir, { recursive: true });
  const chosen = { state: "picked", issue: 3, reason: "Todo", queue: "merge", repository: "o/r" };
  writeFileSync(join(dir, "pick.json"), JSON.stringify(chosen));
  const previous = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = TICK;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.WORKFLOW_ID;
    } else {
      process.env.WORKFLOW_ID = previous;
    }
  });
  return { dir, options: { queue: "merge", workflow: "pbi-merge-queue", dir, source: dir } };
}

test("E2: a resumed worker on the picked issue means no second worker, and the tick says which", (t) => {
  const { dir, options } = pickedTick(t);
  // The resumed run waits to start, which `workflow status` leaves out and the
  // latest-runs list shows.
  const live = () => liveRuns([], [worker("run-resumed", "pending")]);
  const out = JSON.parse(workCommand(options, live));
  assert.equal(out.outcome, "gave-up");
  assert.equal(out.issue, 3);
  assert.ok(out.reason.includes("#3") && out.reason.includes("run-resumed"), out.reason);
  assert.equal(JSON.parse(readFileSync(join(dir, "work.json"), "utf8")).outcome, "gave-up");
});

test("E2: the tick then ends busy, names the live run, and takes no root", (t) => {
  const { dir, options } = pickedTick(t);
  workCommand(options, () => [worker("run-resumed", "running")]);
  const closed = JSON.parse(tickCommand({ dir }));
  assert.equal(closed.parked, false);
  const report = JSON.parse(pbiReport(dir).stdout);
  assert.deepEqual([report.state, report.issue, report.roots], ["busy", null, []]);
  assert.ok(report.reason.startsWith("busy: ") && report.reason.includes("run-resumed"), report.reason);
});

test("Keeps: a run of another issue, another workflow or this tick is no live worker of the issue", () => {
  const runs = [
    worker("a", "running", "4"),
    worker("b", "running", "3", "pbi-build-work"),
    worker("c", "running", "3", "pbi-merge-queue"),
    worker(TICK, "running", "3"),
  ];
  assert.equal(liveWorker(runs, { worker: WORKER, issue: 3, self: TICK }), null);
  assert.equal(liveWorker([...runs, worker("d", "paused")], { worker: WORKER, issue: 3, self: TICK }).id, "d");
});
