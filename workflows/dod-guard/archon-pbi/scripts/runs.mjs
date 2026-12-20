// Which other runs of the Archon workflows are at work: another live run of the
// same queue, and the branches that Archon's run worktrees still have checked
// out. A queue's pick reads these before it takes a root.
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { queueNames } from "../../archon-shared/scripts/worker.mjs";

export const LIVE = new Set(["running", "pending", "paused"]);

// Another live run of the same queue holds a root this run would pick too.
// A trigger binding's capacity keeps its own runs apart; this keeps a run
// started by hand from working beside them. `runs` is `archon workflow
// status --json`'s list, which includes this run. A queue's worker run
// (worker.mjs) is the queue at work, so a live worker keeps the next tick
// from picking, as a live tick does.
export function busyWith(runs, workflow, self) {
  const names = queueNames(workflow);
  return runs.filter((run) => names.includes(run.workflow_name) && run.id !== self && LIVE.has(run.status));
}

// A status command that failed and printed nothing, which a lost connection
// or a machine starting many runs at once leaves behind. The next tick lists
// the runs again, so a pick treats it as busy rather than a failed run
// (pbi-pick.mjs busyReason). A failure that printed a message is a plain
// Error, because a real fault must reach the owner.
export class SilentStatus extends Error {}

const STATUS = "archon workflow status";

// `spawn` is the tests' seam. The error names how the command ended: its exit
// code or the signal that stopped it, and what it printed.
export function liveRuns(cwd, spawn = spawnSync) {
  const result = spawn("archon", ["workflow", "status", "--json"], { cwd, encoding: "utf8" });
  if (result.error) {
    throw new Error(`${STATUS} could not be started: ${result.error.message}`);
  }
  if (result.signal || result.status !== 0) {
    const ended = result.signal ? `was stopped by ${result.signal}` : `ended with exit code ${result.status}`;
    const said = (result.stderr || result.stdout || "").trim();
    if (said === "") {
      throw new SilentStatus(`${STATUS} ${ended} and printed nothing`);
    }
    throw new Error(`${STATUS} ${ended}: ${said}`);
  }
  return JSON.parse(result.stdout).runs;
}

// Whether `path` is `folder`, which is null when no folder is left out.
const isFolder = (path, folder) =>
  folder !== null && resolve(path) === resolve(folder);

// Archon's run worktrees outlive their runs, so a branch one of them has
// checked out stays there until something switches away from it. `porcelain`
// is `git worktree list --porcelain`; `self`, when given, is the one
// worktree to leave out.
export function worktreeBranches(porcelain, self = null) {
  const held = new Map();
  for (const block of porcelain.split(/\n\s*\n/u)) {
    const path = block.match(/^worktree (.+)$/mu)?.[1];
    const branch = block.match(/^branch refs\/heads\/(.+)$/mu)?.[1];
    if (path && branch && !isFolder(path, self)) {
      held.set(branch, path);
    }
  }
  return held;
}

// Every worktree of the repository holds its branch, the checkout `cwd` is in
// too: a tick runs in the repository's own checkout and has no worktree of its
// own (worker.mjs), and the worker's new worktree cannot take a branch any of
// them has checked out.
export function heldElsewhere(cwd) {
  const args = ["worktree", "list", "--porcelain"];
  return worktreeBranches(execFileSync("git", args, { cwd, encoding: "utf8" }));
}
