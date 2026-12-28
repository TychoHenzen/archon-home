// The dead runs the sweep (dead-runs.mjs) looks at, read from Archon's database.
import { hostname } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { WORKERS } from "../../archon-shared/scripts/worker.mjs";
import { DISPATCH_WORKFLOW, STAGES } from "./dispatch-stages.mjs";
import { isGone, objectIn } from "./lost-starts.mjs";

export const TICKS = new Set([...Object.keys(WORKERS), DISPATCH_WORKFLOW]);

// The runs the owner's timers and queues start. A run the owner started by
// hand, such as quick-pbi, is the owner's to resume or drop.
const OURS = new Set([
  ...TICKS,
  ...Object.values(WORKERS),
  ...STAGES.map(({ workflow }) => workflow),
  "pbi-ask",
  "pbi-queue-alert",
]);

// The runs at "running" whose process ran on this machine and is gone, with
// the checkout of their project and the worktree of the run. A paused run has no process while it waits
// for the owner, so it is never looked at.
// ASSUMPTION: a run that wrote something in the last five minutes may be
// changing hands from the process that launched it to its own, so its process
// being gone proves nothing yet.
// ASSUMPTION: the table and columns are Archon 0.18's and 0.19's. A release
// that renames them makes the query throw, which the plan node's log shows.
export function deadRuns(path, { gone = isGone, host = hostname() } = {}) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT r.id, r.workflow_name, r.metadata, r.working_path, c.default_cwd " +
          "FROM remote_agent_workflow_runs r " +
          "JOIN remote_agent_codebases c ON c.id = r.codebase_id " +
          "WHERE r.status = 'running' AND r.last_activity_at < datetime('now', '-5 minutes') ORDER BY r.started_at",
      )
      .all();
    return rows.flatMap(({ id, workflow_name: workflow, metadata, default_cwd: cwd, working_path: worktree }) => {
      const owner = objectIn(metadata).execution_owner ?? {};
      const here = String(owner.host ?? "").toLowerCase() === host.toLowerCase();
      const died = OURS.has(workflow) && here && Number.isInteger(owner.pid) && gone(owner.pid);
      return died ? [{ id, workflow, cwd, worktree }] : [];
    });
  } finally {
    db.close();
  }
}

// How long a start may wait for a process before it counts as stranded.
// ASSUMPTION: a start that waits for a slot behind live work waits no longer
// than that work lasts, and no run of ours has lasted twelve hours. One
// abandoned too early loses nothing: it ran no node, and its queue's next
// tick starts it again.
export const STRANDED_HOURS = 12;

// A tick waits behind nothing: every binding starts its tick with overlap
// "skip", so a fire that finds the resource busy is skipped, not left
// pending. A tick left pending is also the start that stops a whole
// repository, because every later fire of its binding is skipped with that
// run as its blocker. On 2026-12-28 one pbi-dispatch start that no process
// took stopped every Odd Assembly queue for eight hours that way.
// ASSUMPTION: an hour is far longer than a live tick takes to name its
// process. On 2026-12-27, with the database locked for hours, a start still
// named its process within five minutes.
export const STRANDED_TICK_HOURS = 1;

// The hours after which a start of `workflow` that no process took is stranded.
export function strandedAfter(workflow) {
  return TICKS.has(workflow) ? STRANDED_TICK_HOURS : STRANDED_HOURS;
}

// The runs still "pending" that no process ever took: ours, naming no
// process, and with nothing written since Archon made them. Archon keeps such
// a run pending for good, and a queue's pick counts it as live work (runs.mjs
// LIVE). Two of them, from 2026-12-22 and 2026-12-24, stopped write-off's
// refine queue until someone abandoned them by hand on 2026-12-27.
export function strandedRuns(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT r.id, r.workflow_name, r.metadata, c.default_cwd, " +
          "(julianday('now') - julianday(r.last_activity_at)) * 24 AS quiet " +
          "FROM remote_agent_workflow_runs r " +
          "JOIN remote_agent_codebases c ON c.id = r.codebase_id " +
          "WHERE r.status = 'pending' AND r.last_activity_at < datetime('now', ?) ORDER BY r.started_at",
      )
      .all(`-${Math.min(STRANDED_TICK_HOURS, STRANDED_HOURS)} hours`);
    return rows.flatMap(({ id, workflow_name: workflow, metadata, default_cwd: cwd, quiet }) => {
      const taken = objectIn(metadata).execution_owner != null;
      const hours = strandedAfter(workflow);
      return OURS.has(workflow) && !taken && quiet >= hours ? [{ id, workflow, cwd, hours }] : [];
    });
  } finally {
    db.close();
  }
}
