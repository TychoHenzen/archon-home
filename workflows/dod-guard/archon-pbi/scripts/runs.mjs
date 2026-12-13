// Which other runs of the Archon workflows are at work: another live run of the
// same queue, and the branches that Archon's run worktrees still have checked
// out. A queue's pick reads these before it takes a root.
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";

export const LIVE = new Set(["running", "pending", "paused"]);

// Another live run of the same queue holds a root this run would pick too.
// A trigger binding's capacity keeps its own runs apart; this keeps a run
// started by hand from working beside them. `runs` is `archon workflow
// status --json`'s list, which includes this run.
export function busyWith(runs, workflow, self) {
  return runs.filter((run) => run.workflow_name === workflow && run.id !== self && LIVE.has(run.status));
}

export function liveRuns(cwd) {
  const result = spawnSync("archon", ["workflow", "status", "--json"], { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`archon workflow status failed: ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout).runs;
}

// Archon's run worktrees outlive their runs, so a branch one of them has
// checked out stays there until something switches away from it. `porcelain`
// is `git worktree list --porcelain`; `self` is this worktree, left out.
export function worktreeBranches(porcelain, self) {
  const held = new Map();
  for (const block of porcelain.split(/\n\s*\n/u)) {
    const path = block.match(/^worktree (.+)$/mu)?.[1];
    const branch = block.match(/^branch refs\/heads\/(.+)$/mu)?.[1];
    if (path && branch && resolve(path) !== resolve(self)) {
      held.set(branch, path);
    }
  }
  return held;
}

export function heldElsewhere(cwd) {
  const git = (args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  return worktreeBranches(git(["worktree", "list", "--porcelain"]), git(["rev-parse", "--show-toplevel"]).trim());
}
