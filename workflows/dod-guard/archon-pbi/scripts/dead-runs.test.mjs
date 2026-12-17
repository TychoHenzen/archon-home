import assert from "node:assert/strict";
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { deadRuns, RESUME_GRACE_MS, RESUMES, sweepCommand } from "./dead-runs.mjs";

const HOST = "Laptop";
const DEAD = 101;
const ALIVE = 202;
const look = { host: HOST, gone: (pid) => pid === DEAD };

// One run of a stand-in archon.db: by default a build worker whose process
// died and that last wrote something ten minutes ago.
const row = (id, more = {}) => ({
  id,
  workflow: "pbi-build-work",
  status: "running",
  owner: { host: HOST, pid: DEAD },
  quiet: 10,
  ...more,
});

function database(t, runs) {
  const path = join(scratch(t), "archon.db");
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE remote_agent_codebases (id TEXT, default_cwd TEXT);" +
      "INSERT INTO remote_agent_codebases VALUES ('c', 'C:/repo');" +
      "CREATE TABLE remote_agent_workflow_runs (id TEXT, codebase_id TEXT, workflow_name TEXT, status TEXT, " +
      "metadata TEXT, started_at TEXT, last_activity_at TEXT)",
  );
  const add = db.prepare(
    "INSERT INTO remote_agent_workflow_runs VALUES (?, 'c', ?, ?, ?, datetime('now'), datetime('now', ?))",
  );
  for (const { id, workflow, status, owner, quiet } of runs) {
    add.run(id, workflow, status, JSON.stringify(owner ? { execution_owner: owner } : {}), `-${quiet} minutes`);
  }
  db.close();
  return path;
}

test("only a quiet running run of ours, on this machine, whose process is gone is dead", (t) => {
  const path = database(t, [
    row("dead"),
    row("other-case", { owner: { host: "LAPTOP", pid: DEAD } }),
    row("live", { owner: { host: HOST, pid: ALIVE } }),
    row("paused", { status: "paused" }),
    row("pending", { status: "pending" }),
    row("failed", { status: "failed" }),
    row("elsewhere", { owner: { host: "other", pid: DEAD } }),
    row("unowned", { owner: null }),
    row("handing-over", { quiet: 1 }),
    row("by-hand", { workflow: "quick-pbi" }),
  ]);
  const found = deadRuns(path, look);
  assert.deepEqual(found.map(({ id }) => id), ["dead", "other-case"]);
  assert.deepEqual(found[0], { id: "dead", workflow: "pbi-build-work", cwd: "C:/repo" });
});

function sweeper(t, runs, { status = 0 } = {}) {
  const dir = scratch(t);
  const resumed = [];
  const abandoned = [];
  const run = (file, args, options) => {
    abandoned.push([file, ...args, options.cwd]);
    return { status, stderr: "refused" };
  };
  const state = scratch(t);
  const seams = { ...look, path: database(t, runs), state, run, resume: ({ id }) => resumed.push(id) };
  const sweep = (more = {}, options = {}) => sweepCommand({ dir, ...options }, { ...seams, ...more });
  // Makes every resume so far look as old as the grace it gets.
  const age = () => {
    const then = new Date(Date.now() - RESUME_GRACE_MS - 1000);
    const marks = join(state, "resumed");
    readdirSync(marks).forEach((name) => utimesSync(join(marks, name), then, then));
  };
  return { dir, resumed, abandoned, sweep, age };
}

const gaveUp = (id) => ["archon", "workflow", "abandon", id, "C:/repo"];

test("a dead worker is resumed, and left alone while that resume starts", (t) => {
  const { resumed, abandoned, sweep } = sweeper(t, [row("w")]);
  sweep();
  sweep();
  assert.deepEqual(resumed, ["w"]);
  assert.deepEqual(abandoned, []);
});

test("a worker that keeps dying is resumed a few times and then abandoned", (t) => {
  const { resumed, abandoned, sweep, age } = sweeper(t, [row("w")]);
  for (let death = 0; death < RESUMES; death += 1) {
    sweep();
    age();
  }
  assert.equal(resumed.length, RESUMES);
  assert.deepEqual(abandoned, []);
  sweep();
  assert.equal(resumed.length, RESUMES);
  assert.deepEqual(abandoned, [gaveUp("w")]);
});

test("a dead tick and a dead dispatch run are abandoned at once", (t) => {
  const { resumed, abandoned, sweep } = sweeper(t, [
    row("tick", { workflow: "pbi-merge-queue" }),
    row("dispatch", { workflow: "pbi-dispatch" }),
  ]);
  sweep();
  assert.deepEqual(resumed, []);
  assert.deepEqual(abandoned, [gaveUp("tick"), gaveUp("dispatch")]);
});

test("a stage without a worker is resumed, as a worker is", (t) => {
  const { resumed, sweep } = sweeper(t, [row("review", { workflow: "daily-review" })]);
  sweep();
  assert.deepEqual(resumed, ["review"]);
});

test("a run Archon will not abandon does not stop the sweep", (t) => {
  const runs = ["a", "b"].map((id) => row(id, { workflow: "pbi-build-queue" }));
  const { abandoned, sweep } = sweeper(t, runs, { status: 1 });
  assert.equal(sweep(), "");
  assert.equal(abandoned.length, 2);
});

test("a dry run and a machine short of room touch nothing", (t) => {
  const { dir, resumed, abandoned, sweep } = sweeper(t, [row("w"), row("tick", { workflow: "pbi-merge-queue" })]);
  sweep({}, { "dry-run": "true" });
  mkdirSync(join(dir, "dispatch"));
  writeFileSync(join(dir, "dispatch", "room.json"), JSON.stringify({ short: "low on memory" }));
  sweep();
  assert.deepEqual([resumed, abandoned], [[], []]);
});
