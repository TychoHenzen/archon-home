// Frees the queues held by runs whose process died, and by starts no process
// ever took.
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
// - A run that is dead again after RESUMES resumes is abandoned. Archon then
//   removes its worktree with any uncommitted changes and keeps its branch, and
//   the queue takes the issue up again in a fresh worktree. So the sweep first
//   keeps those changes on a pushed kept/ branch, as a stopped stage's are
//   kept (#214).
// - A start that no process took ran no node and holds no worktree, so it is
//   abandoned: a tick's after STRANDED_TICK_HOURS, because it stops every later
//   fire of its binding, and any other after STRANDED_HOURS (dead-query.mjs
//   strandedRuns).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { shortOfRoom } from "./dispatch-room.mjs";
import { stateDir } from "./dispatch-state.mjs";
import { keepDeadWork } from "./dead-kept.mjs";
import { abandon, startResume } from "./dead-actions.mjs";
import { claim, dropOldMarks } from "./dead-marks.mjs";
import { deadRuns, strandedRuns, TICKS } from "./dead-query.mjs";
import { databasePath } from "./lost-starts.mjs";

// The plan node has 30 minutes, most of them for its picks, so a sweep that has
// worked this long leaves the rest to the next one.
export const SWEEP_MS = 5 * 60_000;

// Abandons the run. Archon removes its worktree with every edit no commit
// records, so a worker run's edits are saved first, in the time the sweep has
// left (#214). A tick or a dispatch run holds nothing a new one would not find
// again.
function abandonKeeping(dead, { run, left }) {
  const kept = TICKS.has(dead.workflow) ? "" : keepDeadWork(dead, left());
  return abandon(dead, run) + (kept ? `; ${kept}` : "");
}

// What the sweep does with one dead run, as the words of its log line.
function handle(dead, { marks, now, resume, ...rest }) {
  const act = TICKS.has(dead.workflow) ? "abandon" : claim(marks, dead.id, now);
  if (act === "resume") {
    resume(dead);
    return "is being resumed";
  }
  return act === "abandon" ? abandonKeeping(dead, rest) : "waits for the resume it was given last";
}

const marksIn = (state, now) => {
  const marks = join(state, "resumed");
  mkdirSync(marks, { recursive: true });
  dropOldMarks(marks, now);
  return marks;
};

// A machine short of memory or disk keeps its dead runs, since a resumed run
// needs both.
const idle = ({ dir, "dry-run": dry = "false" }, path) =>
  flagOption(dry, "dry_run") || shortOfRoom(dir) || !existsSync(path);

// Says what it did on stderr, which is the node's log.
export function sweepCommand(options, seams = {}) {
  const own = { path: databasePath(), state: stateDir(), now: Date.now(), run: spawnSync, resume: startResume };
  const { path, state, now, run, resume, budget = SWEEP_MS, ...look } = { ...own, ...seams };
  if (idle(options, path)) {
    return "";
  }
  const marks = marksIn(state, now);
  const end = Date.now() + budget;
  const left = () => end - Date.now();
  const found = [
    ...deadRuns(path, look).map((dead) => ({
      ...dead,
      why: "whose process died",
      settle: () => handle(dead, { marks, now, resume, run, left }),
    })),
    ...strandedRuns(path).map((lost) => ({
      ...lost,
      why: `which no process took in ${lost.hours} ${lost.hours === 1 ? "hour" : "hours"}`,
      settle: () => abandon(lost, run),
    })),
  ];
  for (const { id, workflow, why, settle } of found) {
    if (left() < 0) {
      process.stderr.write("the sweep ran out of time, so the next one clears the rest\n");
      break;
    }
    process.stderr.write(`${workflow} run ${id}, ${why}, ${settle()}\n`);
  }
  return "";
}

runCli({ url: import.meta.url, name: "dead-runs.mjs", commands: { sweep: sweepCommand } });
