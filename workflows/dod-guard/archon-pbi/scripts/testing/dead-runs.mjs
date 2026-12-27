// What the tests of the sweep of dead runs share (dead-runs.mjs): a stand-in
// archon.db, and a sweep whose `archon` calls are recorded.
import { readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { RESUME_GRACE_MS } from "../dead-marks.mjs";
import { sweepCommand } from "../dead-runs.mjs";

export const HOST = "Laptop";
export const DEAD = 101;
export const ALIVE = 202;
export const look = { host: HOST, gone: (pid) => pid === DEAD };

// One run of a stand-in archon.db: by default a build worker whose process
// died and that last wrote something ten minutes ago. `worktree` is the folder
// Archon made for the run.
export const row = (id, more = {}) => ({
  id,
  workflow: "pbi-build-work",
  status: "running",
  owner: { host: HOST, pid: DEAD },
  quiet: 10,
  worktree: null,
  ...more,
});

export function database(t, runs) {
  const path = join(scratch(t), "archon.db");
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE remote_agent_codebases (id TEXT, default_cwd TEXT);" +
      "INSERT INTO remote_agent_codebases VALUES ('c', 'C:/repo');" +
      "CREATE TABLE remote_agent_workflow_runs (id TEXT, codebase_id TEXT, workflow_name TEXT, status TEXT, " +
      "metadata TEXT, started_at TEXT, last_activity_at TEXT, working_path TEXT)",
  );
  const add = db.prepare(
    "INSERT INTO remote_agent_workflow_runs VALUES (?, 'c', ?, ?, ?, datetime('now'), datetime('now', ?), ?)",
  );
  for (const { id, workflow, status, owner, quiet, worktree } of runs) {
    const metadata = JSON.stringify(owner ? { execution_owner: owner } : {});
    add.run(id, workflow, status, metadata, `-${quiet} minutes`, worktree);
  }
  db.close();
  return path;
}

// `during` is called with the run's id at the moment `archon workflow abandon`
// runs, so a test can look at what the sweep had done by then.
export function sweeper(t, runs, { status = 0, during = () => {} } = {}) {
  const dir = scratch(t);
  const resumed = [];
  const abandoned = [];
  const logged = [];
  const run = (file, args, options) => {
    if (args[0] === "version") return { status: 0, stdout: "Archon CLI v0.19.0\n" };
    during(args[2]);
    abandoned.push([file, ...args, options.cwd]);
    return { status, stderr: "refused" };
  };
  const state = scratch(t);
  const seams = { ...look, path: database(t, runs), state, run, resume: ({ id }) => resumed.push(id) };
  const sweep = (more = {}, options = {}) => {
    const write = process.stderr.write;
    process.stderr.write = (chunk) => logged.push(String(chunk));
    try {
      return sweepCommand({ dir, ...options }, { ...seams, ...more });
    } finally {
      process.stderr.write = write;
    }
  };
  // Makes every resume so far look as old as the grace it gets.
  const age = () => {
    const then = new Date(Date.now() - RESUME_GRACE_MS - 1000);
    const marks = join(state, "resumed");
    readdirSync(marks).forEach((name) => utimesSync(join(marks, name), then, then));
  };
  return { dir, resumed, abandoned, logged, sweep, age };
}

export const gaveUp = (id) => ["archon", "workflow", "abandon", id, "C:/repo"];
