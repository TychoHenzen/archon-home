// Keeps, or removes with its branch, one worktree that a failed setup left
// locked.
import { keepReason } from "./cleanup.mjs";
import { builder } from "./launchfailed-archon.mjs";

// The lock note, up to the id after it.
export const SETUP_LOCK = /^archon: worktree setup in progress\b/u;
export const setupLock = (note) => SETUP_LOCK.test(note);

const segments = (path) => path.split(/[\\/]/u).filter((part) => part !== "");

// ASSUMPTION: Archon puts a worktree at worktrees/<its branch name>, so the
// branch it made for the worktree is the last two segments of the path
// (archon/task-pbi-refine-queue-f7e3d957). A branch of another name is
// someone else's work and stays.
const madeBranch = (path) => segments(path).slice(-2).join("/");

// Why the worktree's own branch holds work no remote has, or null. keepReason
// checks the submodules and the files; this is the commit of the worktree.
function branchLoss(git, path) {
  const result = git(path, ["rev-list", "HEAD", "--not", "--remotes"]);
  if (result.status !== 0) {
    return `git cannot list its commits: ${result.stderr.trim()}`;
  }
  const commits = result.stdout.split(/\r?\n/u);
  const count = commits.filter((line) => line.trim() !== "").length;
  return count > 0 ? `its branch has ${count} commit(s) on no remote` : null;
}

// Why the worktree stays, as { keep }, or else the run it goes for.
function verdict({ repo, entry }, { archon, git }) {
  const { path } = entry;
  const found = builder(archon, repo, segments(path).at(-1));
  if (found.keep) return found;
  const allowed = { lockAllowed: setupLock };
  const reason =
    keepReason(git, { repo, path }, allowed) ?? branchLoss(git, path);
  return reason ? { keep: reason } : found;
}

function removeWorktree(git, repo, path) {
  const gone = git(repo, ["worktree", "remove", "--force", "--force", path]);
  if (gone.status !== 0) {
    throw new Error(`git worktree remove failed: ${gone.stderr.trim()}`);
  }
}

// Deletes the branch Archon made for the removed worktree, whose commits are
// all on a remote, as branchLoss just showed.
function deleteBranch(git, { repo, entry }, removed) {
  if (entry.branch !== madeBranch(entry.path)) return;
  const deleted = git(repo, ["branch", "-D", entry.branch]);
  removed.branchDeleted = deleted.status === 0;
  if (!removed.branchDeleted) {
    const problem = "removed the worktree, but git could not delete its branch";
    throw new Error(`${problem}: ${deleted.stderr.trim()}`);
  }
}

// One locked worktree, added to the report's part it ends up in.
export function settle(worktree, { archon, git }, report) {
  const { repo, entry } = worktree;
  const { path } = entry;
  const at = { branch: entry.branch ?? madeBranch(path), path };
  try {
    const found = verdict(worktree, { archon, git });
    if (found.keep) {
      report.kept.push({ ...at, reason: found.keep });
      return;
    }
    removeWorktree(git, repo, path);
    const { run, ended } = found;
    const removed = { ...at, run, ended, branchDeleted: false };
    report.removed.push(removed);
    deleteBranch(git, worktree, removed);
  } catch (error) {
    report.failed.push({ ...at, error: error.message });
  }
}
