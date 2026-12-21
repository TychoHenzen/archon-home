// The commits of a worktree's own branch that no remote has, which keepReason
// (cleanup-worktree.mjs) leaves out: it checks the files and the submodules, and a
// merged pass only meets branches that already merged. The check command and
// the daily review both ask this one question, so they name the same commits
// for the same worktree.

// A reason names this many commits, then says how many more there are.
const NAMED = 5;

const firstLine = (text) => text.split(/\r?\n/u).find((line) => line.trim() !== "")?.trim();

// Why the worktree's own branch holds work no remote has, or null. A commit is
// on a remote when a remote-tracking branch reaches it. `git` is a function
// like runGit: it takes a folder and arguments and returns { status, stdout,
// stderr }. A branch git cannot list is not known to be safe, so it is a reason
// too.
export function branchLoss(git, path) {
  const listed = git(path, ["rev-list", "--abbrev-commit", "HEAD", "--not", "--remotes"]);
  if (listed.status !== 0) {
    return `git cannot list its commits: ${firstLine(listed.stderr) ?? `exit ${listed.status}`}`;
  }
  const commits = listed.stdout.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== "");
  if (commits.length === 0) return null;
  const more = commits.length > NAMED ? ` and ${commits.length - NAMED} more` : "";
  return `its branch has ${commits.length} commit(s) on no remote (${commits.slice(0, NAMED).join(", ")}${more})`;
}
