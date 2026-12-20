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

// A status command that failed and printed nothing: the pick goes busy on it
// (pick-choice.mjs busyReason), and the next tick lists the runs again. A
// failure that printed a message is a plain Error and fails the run.
export class SilentStatus extends Error {}

const STATUS = "archon workflow status";

const endedAs = ({ status, signal }) => (signal ? `was stopped by ${signal}` : `ended with exit code ${status}`);
const printed = ({ stderr, stdout }) => (stderr || stdout || "").trim();

// How the status command failed, as an error, or null when it succeeded. The
// message names its exit code or the signal that stopped it, and what it printed.
function statusFailure(result) {
  if (result.error) {
    return new Error(`${STATUS} could not be started: ${result.error.message}`);
  }
  if (!result.signal && result.status === 0) {
    return null;
  }
  const how = `${STATUS} ${endedAs(result)}`;
  const said = printed(result);
  return said === "" ? new SilentStatus(`${how} and printed nothing`) : new Error(`${how}: ${said}`);
}

// `spawn` is the tests' seam.
export function liveRuns(cwd, spawn = spawnSync) {
  const result = spawn("archon", ["workflow", "status", "--json"], { cwd, encoding: "utf8" });
  const failure = statusFailure(result);
  if (failure) {
    throw failure;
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
