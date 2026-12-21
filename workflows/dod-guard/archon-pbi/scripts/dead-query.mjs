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
