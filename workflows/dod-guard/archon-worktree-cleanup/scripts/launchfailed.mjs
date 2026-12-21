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

export function removeLeftBehind({ archon = runArchon, git = runGit } = {}) {
  const report = { removed: [], kept: [], failed: [] };
  for (const repo of registeredRepos(archon)) {
    let locked;
    try {
      locked = worktreeList(git, repo).slice(1).filter(lockedBySetup);
    } catch (error) {
      report.failed.push({ branch: null, path: repo, error: error.message });
      continue;
    }
    for (const entry of locked) {
      settle({ repo, entry }, { archon, git }, report);
    }
  }
  return report;
}

runCli({
  url: import.meta.url,
  name: "launchfailed.mjs",
  commands: {
    run: (args) => {
      const report = removeLeftBehind();
      if (args.dir) saveReport(args.dir, REPORTS.launchFailed, report);
      const err = failureSentence(report.failed, ["locked worktree", "locked worktrees"]);
      return { out: JSON.stringify(report, null, 2), code: err ? 1 : 0, err };
    },
  },
});
