// #267, E2: right before a merge queue's tick starts a worker, it asks Archon
// again for a live worker on the picked issue. A failed worker someone resumed
// after the pick is one, and the tick then starts no second worker on the issue.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { liveWorker } from "./live-holder.mjs";
import { tickCommand, workCommand } from "./pbi-work.mjs";
import { liveRuns } from "./run-list.mjs";
import { pbiReport } from "./testing/pbi-cli.mjs";
import { runIdAs } from "./testing/run-id.mjs";
import { guardedWorkCommand } from "./work-guard.mjs";

const TICK = "tick-1";

const worker = (id, status, { issue = "3", workflow = "pbi-merge-work" } = {}) => ({
  id,
  workflow_name: workflow,
  status,
  metadata: { inputs: { issue } },
});

// A tick folder whose pick chose issue 3 and whose work node is about to run.
function pickedTick(t) {
  const dir = join(scratch(t, "work-guard-"), "pbi");
  mkdirSync(dir, { recursive: true });
  const chosen = { state: "picked", issue: 3, reason: "Todo", queue: "merge", repository: "o/r" };
  writeFileSync(join(dir, "pick.json"), JSON.stringify(chosen));
  runIdAs(t, TICK);
  return { dir, options: { queue: "merge", workflow: "pbi-merge-queue", dir, source: dir } };
}

const started = () => assert.fail("no worker is started");

test("E2: a resumed worker on the picked issue means no second worker, and the tick says which", (t) => {
  const { dir, options } = pickedTick(t);
  // The resumed run waits to start, which `workflow status` leaves out and the
  // pending-runs list shows.
  const live = () => liveRuns([], [worker("run-resumed", "pending")]);
  const out = JSON.parse(guardedWorkCommand(options, { live, start: started }));
  assert.equal(out.outcome, "gave-up");
  assert.equal(out.issue, 3);
  assert.ok(out.reason.includes("#3") && out.reason.includes("run-resumed"), out.reason);
  assert.equal(JSON.parse(readFileSync(join(dir, "work.json"), "utf8")).outcome, "gave-up");
});

test("E2: the tick then ends busy, names the live run, and takes no root", (t) => {
  const { dir, options } = pickedTick(t);
  guardedWorkCommand(options, { live: () => [worker("run-resumed", "running")], start: started });
  assert.equal(JSON.parse(tickCommand({ dir })).parked, false);
  const report = JSON.parse(pbiReport(dir).stdout);
  assert.deepEqual([report.state, report.issue, report.roots], ["busy", null, []]);
  assert.ok(report.reason.startsWith("busy: ") && report.reason.includes("run-resumed"), report.reason);
});

test("Keeps: a tick with no live worker on the issue starts its worker as before", (t) => {
  const { options } = pickedTick(t);
  const live = () => [worker("a", "running", { issue: "4" }), worker("b", "completed")];
  const start = (given) => `started with ${given.workflow}`;
  assert.equal(guardedWorkCommand(options, { live, start }), "started with pbi-merge-queue");
});

test("Keeps: a run of another issue, another workflow or this tick is no live worker of the issue", () => {
  const runs = [
    worker("a", "running", { issue: "4" }),
    worker("b", "running", { workflow: "pbi-build-work" }),
    worker("c", "running", { workflow: "pbi-merge-queue" }),
    worker(TICK, "running"),
  ];
  const find = (list) => liveWorker(list, { worker: "pbi-merge-work", issue: 3, self: TICK });
  assert.equal(find(runs), null);
  assert.equal(find([...runs, worker("d", "paused")]).id, "d");
});

test("the queue forwards explicit branch probe opt-in only to build workers", (t) => {
  const { options } = pickedTick(t);
  const build = { ...options, queue: "build", workflow: "pbi-build-queue" };
  const expected = (optedIn) => ({ inputs, worker }) => {
    assert.equal(worker, "pbi-build-work");
    assert.equal(inputs.includes("branch_probe=true"), optedIn);
    return { outcome: "started", run: "worker" };
  };
  workCommand(build, expected(false));
  workCommand({ ...build, "branch-probe": "true" }, expected(true));
  assert.throws(() => workCommand({ ...options, "branch-probe": "true" }, started), /only available to build/u);
});
