// Archon's lists of runs, read the way the queues need them: the project's
// live runs, and the checkout a run's project is found from. They live apart
// from ask.mjs, which loads dod-guard, so a node that only needs to know which
// runs are live loads nothing of it (#267).
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { listedRuns } from "../../archon-shared/scripts/archon.mjs";
import { liveRuns as statusRuns } from "./live-runs.mjs";
import { LIVE } from "./runs.mjs";

// Output the caller already holds, as Archon's shared reader takes a reply.
export const printedReply = (stdout) => () => ({ status: 0, stdout });

// Archon resolves a run's project from its folder. A queue run works in a
// worktree that a later cleanup removes, and the question may wait for days,
// so pbi-ask starts in the checkout the worktree belongs to.
export function mainCheckout(cwd) {
  const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`${cwd} is not inside a git checkout: ${result.stderr.trim()}`);
  }
  return dirname(result.stdout.trim());
}

// A failed listing would otherwise read as no runs, and so as no question
// asked.
export const runsOf = (stdout) => listedRuns(printedReply(stdout), ["workflow", "runs"]);

function archonRuns(folder, args) {
  const result = spawnSync("archon", ["workflow", ...args, "--json"], { cwd: folder, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`archon workflow ${args[0]} failed: ${result.stderr.trim()}`);
  }
  return runsOf(result.stdout);
}

// The project's running and paused runs, read as the queues' picks read them
// (live-runs.mjs). It leaves out a pending run.
export { statusRuns };

// The project's latest runs, ended ones too, newest first.
export const recentRuns = (folder) => archonRuns(folder, ["runs", "--limit", "50"]);

// The project's pending runs, whenever they began, up to a limit no machine
// reaches (a handful are live at once). A run someone resumed keeps its old
// start time, so it can wait to start behind more than 50 newer runs, which
// the latest runs above would not reach.
const PENDING_LIMIT = 400;
export const pendingRuns = (folder) =>
  archonRuns(folder, ["runs", "--status", "pending", "--limit", String(PENDING_LIMIT)]);

// Every live run: `workflow status` has no limit but leaves out pending runs,
// which a detached launch starts as. A pending run is seconds old, so the
// latest runs list it; a question paused for days may have dropped out of
// them, so neither listing alone will do.
export function liveRuns(listed, recent) {
  const live = new Map(listed.map((run) => [run.id, run]));
  for (const run of recent) {
    if (LIVE.has(run.status) && !live.has(run.id)) {
      live.set(run.id, run);
    }
  }
  return [...live.values()];
}

// The live runs of the project that `folder` belongs to, read from Archon: the
// status listing, and the pending runs of any age, which it leaves out.
export const liveRunsOf = (folder) => liveRuns(statusRuns(folder), pendingRuns(folder));
