// Removes the worktrees that a run left locked when its setup failed.
//
// Archon locks a worktree with the note "archon: worktree setup in progress:
// <id>" while it builds one, and takes the lock off when the build is done. A
// run that fails during its build (the workspace timed out, or the Assets
// submodule took too long) leaves the lock on. Archon has no environment
// record of such a worktree, so neither of its cleanups lists it, and git
// refuses to remove a locked worktree unless forced twice. On 2026-12-11 six
// of these stayed on disk in CardCleaner and write-off, each a full checkout.
//
// For each registered repository this takes the worktrees locked that way,
// asks Archon what became of the run that built each, and removes the ones
// whose run failed, was cancelled or has no record, when nothing in them would
// be lost: the checks of cleanup-worktree.mjs's keepReason, and no commit of the
// worktree's own on no remote. A worktree whose run is still live, or that
// fails a check, stays, and the report lists it under `kept` with the reason.
import { existsSync } from "node:fs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import {
  REPORTS,
  runArchon,
  runGit,
  saveReport,
  worktreeList,
} from "./cleanup.mjs";
import { registeredRepos } from "./launchfailed-archon.mjs";
import { settle, setupLock } from "./launchfailed-settle.mjs";
import { failureSentence } from "./failures.mjs";

const lockedBySetup = ({ lockReason }) =>
  lockReason !== null && setupLock(lockReason);

// Archon keeps a project registered after its folder is deleted or emptied, as
// the two test projects of 2026-12-15 and 2026-12-16 were, and its command
// line cannot unregister one. Such a folder has nothing to clean, so the
// report keeps it with the reason. Any other git failure stays a failure.
const NOT_A_REPO = /\bfatal: not a git repository\b/u;

function goneReason(repo, error) {
  if (!existsSync(repo)) return "the project's folder does not exist";
  if (NOT_A_REPO.test(error.message)) {
    return "the project's folder is not a git repository";
  }
  return null;
}

export function removeLeftBehind({ archon = runArchon, git = runGit } = {}) {
  const report = { removed: [], kept: [], failed: [] };
  for (const repo of registeredRepos(archon)) {
    let locked;
    try {
      locked = worktreeList(git, repo).slice(1).filter(lockedBySetup);
    } catch (error) {
      const reason = goneReason(repo, error);
      if (reason) report.kept.push({ branch: null, path: repo, reason });
      else report.failed.push({ branch: null, path: repo, error: error.message });
      continue;
    }
    for (const entry of locked) {
      settle({ repo, entry }, { archon, git }, report);
    }
  }
  return report;
}

// The run command: exit 1 when a git failed in a real repository, 0 otherwise.
export function runCleanup(args, deps = {}) {
  const report = removeLeftBehind(deps);
  if (args.dir) saveReport(args.dir, REPORTS.launchFailed, report);
  const err = failureSentence(report.failed, ["locked worktree", "locked worktrees"]);
  return { out: JSON.stringify(report, null, 2), code: err ? 1 : 0, err };
}

runCli({
  url: import.meta.url,
  name: "launchfailed.mjs",
  commands: { run: (args) => runCleanup(args) },
});
