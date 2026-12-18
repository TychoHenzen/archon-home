// Frees the queues held by runs whose process died.
//
// A crash, a restart or a full disk ends a run's process without a word, and
// Archon keeps the run at "running". A queue's pick counts it as live work
// (runs.mjs busyWith), so the queue starts nothing until someone resumes or
// abandons the run by hand. On 2026-12-17 that stalled three repositories.
//
// What happens to a dead run depends on what it holds:
// - A queue's tick and a dispatch run hold nothing a new one would not find
//   again, and a tick's pick grows stale, so they are abandoned.
// - Any other run is resumed, which keeps the nodes it finished. Of the 11
//   worker runs resumed after they died on 2026-12-16 and 17, 9 completed, one
//   of them after its second resume.
// - A run that is dead again after RESUMES resumes is abandoned. Archon then removes its
//   worktree with any uncommitted changes and keeps its branch, and the queue
//   takes the issue up again in a fresh worktree. So the sweep first keeps those
//   changes on a pushed kept/ branch, as a stopped stage's are kept (#214).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { WORKERS } from "../../archon-shared/scripts/worker.mjs";
import { ownEnvironment } from "./ask.mjs";
import { shortOfRoom } from "./dispatch-room.mjs";
import { DISPATCH_WORKFLOW, STAGES } from "./dispatch-stages.mjs";
import { stateDir } from "./dispatch-state.mjs";
import { keepDeadWork } from "./dead-kept.mjs";
import { databasePath, isGone, objectIn } from "./lost-starts.mjs";

const TICKS = new Set([...Object.keys(WORKERS), DISPATCH_WORKFLOW]);

// The runs the owner's timers and queues start. A run the owner started by
// hand, such as quick-pbi, is the owner's to resume or drop.
const OURS = new Set([
  ...TICKS,
  ...Object.values(WORKERS),
  ...STAGES.map(({ workflow }) => workflow),
  "pbi-ask",
  "pbi-queue-alert",
]);

// ASSUMPTION: a run that died three more times dies of its own work and not of
// the machine's trouble.
export const RESUMES = 3;

// A resumed run gets a new process once Archon accepts it.
// ASSUMPTION: that takes less than 30 minutes. It took under two on
// 2026-12-17, but starts took up to 40 that morning while memory was short, and
// this sweep does not run then.
export const RESUME_GRACE_MS = 30 * 60_000;
// Archon's retention drops a run after three days, and its mark with it here.
const KEEP_MARKS_MS = 7 * 24 * 60 * 60_000;
const ABANDON_MS = 2 * 60_000;
// The plan node has 30 minutes, most of them for its picks, so a sweep that has
// worked this long leaves the rest to the next one.
export const SWEEP_MS = 5 * 60_000;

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
        "SELECT r.id, r.workflow_name, r.metadata, r.working_path, c.default_cwd FROM remote_agent_workflow_runs r " +
          "JOIN remote_agent_codebases c ON c.id = r.codebase_id " +
          "WHERE r.status = 'running' AND r.last_activity_at < datetime('now', '-5 minutes') ORDER BY r.started_at",
      )
      .all();
    return rows.flatMap(({ id, workflow_name: workflow, metadata, default_cwd: cwd, working_path: worktree }) => {
      const owner = objectIn(metadata).execution_owner ?? {};
      const here = String(owner.host ?? "").toLowerCase() === host.toLowerCase();
      return OURS.has(workflow) && here && Number.isInteger(owner.pid) && gone(owner.pid) ? [{ id, workflow, cwd, worktree }] : [];
    });
  } finally {
    db.close();
  }
}

// Claims the run's next resume by making its mark, <run id>.<number>. A mark is
// made in one step that fails when it is there, so two dispatch runs never
// claim the same one. Returns "resume", "wait" while the last resume may still
// be under way, or "abandon" once all of them are spent.
function claim(marks, id, now) {
  const ages = Array.from({ length: RESUMES }, (_, index) => statSync(join(marks, `${id}.${index + 1}`), { throwIfNoEntry: false }))
    .filter(Boolean)
    .map(({ mtimeMs }) => now - mtimeMs);
  if (ages.some((age) => age < RESUME_GRACE_MS)) {
    return "wait";
  }
  if (ages.length >= RESUMES) {
    return "abandon";
  }
  try {
    writeFileSync(join(marks, `${id}.${ages.length + 1}`), "", { flag: "wx" });
    return "resume";
  } catch (error) {
    if (error.code === "EEXIST") {
      return "wait";
    }
    throw error;
  }
}

function dropOldMarks(marks, now) {
  for (const name of readdirSync(marks)) {
    const mark = join(marks, name);
    if (now - statSync(mark, { throwIfNoEntry: false })?.mtimeMs > KEEP_MARKS_MS) {
      rmSync(mark, { force: true });
    }
  }
}

// The resumed run works for an hour or more, so it gets a process of its own
// that outlives this one. One that never starts leaves the run dead, and a
// later sweep abandons it.
function startResume({ id, cwd }) {
  const child = spawn("archon", ["workflow", "resume", id, "--detach"], {
    cwd,
    env: ownEnvironment(),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}

function abandon({ id, cwd }, run) {
  const options = { cwd, env: ownEnvironment(), encoding: "utf8", timeout: ABANDON_MS };
  const result = run("archon", ["workflow", "abandon", id], options);
  return result.status === 0 ? "was abandoned" : `could not be abandoned: ${String(result.stderr || result.error?.message).trim()}`;
}

// Says what it did on stderr, which is the node's log. A machine short of
// memory or disk keeps its dead runs, since a resumed run needs both.
export function sweepCommand({ dir, "dry-run": dry = "false" }, seams = {}) {
  const { path = databasePath(), state = stateDir(), now = Date.now(), run = spawnSync, resume = startResume, ...look } = seams;
  if (flagOption(dry, "dry_run") || shortOfRoom(dir) || !existsSync(path)) {
    return "";
  }
  const marks = join(state, "resumed");
  mkdirSync(marks, { recursive: true });
  dropOldMarks(marks, now);
  const end = Date.now() + SWEEP_MS;
  for (const dead of deadRuns(path, look)) {
    if (Date.now() > end) {
      process.stderr.write("the sweep ran out of time, so the next one clears the rest\n");
      break;
    }
    const act = TICKS.has(dead.workflow) ? "abandon" : claim(marks, dead.id, now);
    let said = "waits for the resume it was given last";
    if (act === "resume") {
      resume(dead);
      said = "is being resumed";
    } else if (act === "abandon") {
      // A tick or a dispatch run holds nothing a new one would not find again.
      const kept = TICKS.has(dead.workflow) ? "" : keepDeadWork(dead);
      said = abandon(dead, run) + (kept ? `; ${kept}` : "");
    }
    process.stderr.write(`${dead.workflow} run ${dead.id}, whose process died, ${said}\n`);
  }
  return "";
}

runCli({ url: import.meta.url, name: "dead-runs.mjs", commands: { sweep: sweepCommand } });
