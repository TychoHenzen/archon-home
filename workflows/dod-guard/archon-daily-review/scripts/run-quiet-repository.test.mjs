import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runRepository } from "./bindings.mjs";
import { bindingStates } from "./run-quiet.mjs";
import { STUCK_MS, stuckRuns } from "./run-stuck.mjs";

// Real digest 8dcb43ef's two rows and verified native #254 worker 19e87e99.
// Reconstruct only the last-start observations and complete window reach;
// these are sufficient inputs to quietness, not a fabricated live dispatch.
const archive = JSON.parse(readFileSync(new URL("./testing/quiet-repo-archive.json", import.meta.url), "utf8"));
const { bindings, rows, worker, project, window } = archive;
const projects = new Map([[project.id, project.key]]);
const repositoryOfRun = runRepository(projects, bindings);
const runs = rows.filter(({ lastStartedAt }) => lastStartedAt !== null).map((row) => ({
  started_at: row.lastStartedAt, metadata: { resource_start: { bindingId: row.binding } },
}));
runs.push({ started_at: window.from });
const options = { bindings, runs, live: [worker], now: Date.parse(window.to), tasks: null, repositoryOfRun };
const stateOf = (states, id) => states.find(({ binding }) => binding === id);
const writeOff = "write-off-pbi-build-queue";
const dodGuard = "dod-guard-pbi-build-queue";

test("E1: a verified live Write-Off worker cannot mask a stopped dod-guard binding", () => {
  assert.equal(window.complete, true);
  const baseline = bindingStates({ ...options, live: [] });
  for (const row of rows) {
    const actual = stateOf(baseline, row.binding);
    assert.deepEqual([actual.lastStartedAt, actual.stopped, actual.stoppedHours],
      [row.lastStartedAt, row.stopped, row.stoppedHours]);
  }
  const states = bindingStates(options);
  const own = stateOf(states, writeOff);
  const other = stateOf(states, dodGuard);
  assert.equal(own.stopped, false);
  assert.deepEqual(own.activeWorkers, [{ id: worker.id, status: worker.status, startedAt: worker.started_at }]);
  assert.equal(other.stopped, true);
  assert.deepEqual(other.activeWorkers, []);
});

test("unknown repository identity never explains a stopped queue", () => {
  const unknown = bindingStates({ ...options, repositoryOfRun: () => null });
  assert.ok(unknown.every(({ stopped, activeWorkers }) => stopped && activeWorkers.length === 0));
  const noBindingRepo = bindings.map((binding) => ({ ...binding, repository: null }));
  const states = bindingStates({ ...options, bindings: noBindingRepo });
  assert.ok(states.every(({ stopped, activeWorkers }) => stopped && activeWorkers.length === 0));
});

test("only live matching workers explain quietness and stuck detection remains independent", () => {
  for (const status of ["paused", "completed", "cancelled"]) {
    const states = bindingStates({ ...options, live: [{ ...worker, status }] });
    assert.ok(states.every(({ stopped, activeWorkers }) => stopped && activeWorkers.length === 0));
  }
  const stuckAt = Date.parse(worker.started_at) + STUCK_MS;
  assert.deepEqual(stuckRuns([worker], stuckAt, repositoryOfRun), []);
  const [stuck] = stuckRuns([worker], stuckAt + 1, repositoryOfRun);
  assert.equal(stuck.id, worker.id);
  assert.equal(stuck.project, project.key);
});

test("a disabled dispatcher with no starts is not masked by an unrelated live worker", () => {
  const id = "dod-guard-pbi-dispatch";
  const tasks = [{ name: "Archon-dod-guard-pbi-dispatch", enabled: false }];
  const dispatch = { id, workflow: "pbi-dispatch", repository: "TychoHenzen/dod-guard", intervalSeconds: 900 };
  const [state] = bindingStates({ ...options, bindings: [dispatch], tasks });
  assert.equal(state.stopped, true);
  assert.deepEqual(state.task, tasks[0]);
  assert.deepEqual(state.activeWorkers, []);
});
