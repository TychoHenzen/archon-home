// Two worker runs on one issue (#267). A failed worker run that someone resumes
// while its queue starts a fresh worker on the same issue ends up with two runs
// that want the issue's branch, and the one that loses it used to fail its
// checkout, which counted a stop on the issue and parked it. This file finds
// the live run of the same issue that holds the branch (the checkout steps
// aside for it) or that already works the issue (the queue starts no second).
import { execFileSync } from "node:child_process";
import process from "node:process";
import { samePath } from "../../archon-worktree-cleanup/scripts/cleanup-git.mjs";
import { liveRunsOf, mainCheckout } from "./run-list.mjs";
import { LIVE } from "./runs.mjs";
import { worktreeBranches } from "./worktrees.mjs";

// The issue a worker run was started for, which its `issue` input names.
const issueOfRun = (run) => Number(run.metadata?.inputs?.issue);

// The path of the other worktree that has `branch` checked out, or null when
// no worktree but `repo`'s own does.
function otherWorktree(repo, branch) {
  const porcelain = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: repo, encoding: "utf8" });
  return worktreeBranches(porcelain, repo).get(branch) ?? null;
}

// Whether `run` is a live run of issue `issue` other than this one, `self`.
const liveRunOf = (run, { issue, self }) => LIVE.has(run.status) && run.id !== self && issueOfRun(run) === issue;

// The live run of issue `issue` that works in `worktree`, or null. `self` is
// this run's own id, which is never the holder. `runs` are the live runs.
export function runIn(runs, { worktree, issue, self }) {
  const holds = (run) => run.working_path && samePath(run.working_path, worktree);
  const found = runs.find((run) => liveRunOf(run, { issue, self }) && holds(run));
  return found ?? null;
}

// The live run of the same issue that holds `branch` in another worktree, as
// { run, worktree }, or null. A branch left in the worktree of a run that has
// ended is not held by a live run, so the switch fails as before. Archon is
// asked only once a worktree other than this one holds the branch, so an
// ordinary checkout makes no call. `deps` are the tests' seams.
export function liveHolder({ repo, branch, issue }, deps = {}) {
  const { worktree = otherWorktree, runs = (folder) => liveRunsOf(mainCheckout(folder)) } = deps;
  const path = worktree(repo, branch);
  if (!path) {
    return null;
  }
  const run = runIn(runs(repo), { worktree: path, issue, self: process.env.WORKFLOW_ID });
  return run ? { run: run.id, worktree: path } : null;
}

// The live run of `worker` that already works `issue`, or null: running,
// paused, or resumed and waiting to start. The queue's work node asks right
// before it starts a worker. `self` is the tick's own id.
export function liveWorker(runs, { worker, issue, self }) {
  const found = runs.find((run) => run.workflow_name === worker && liveRunOf(run, { issue, self }));
  return found ?? null;
}
