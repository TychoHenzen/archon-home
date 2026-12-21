// Keeps a checkout's submodules at the commits its HEAD records. Git moves
// only the outer repository on a switch, merge or reset, so each submodule
// stays where the last branch left it. The checkout then looks dirty, and a
// later `git add -A` commits that old pointer over the branch's own, which
// undoes whatever submodule change the branch carried. Every script that
// moves HEAD or throws away a stage's edits calls one of these afterwards.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { stallLimits, timeLeft } from "./time-box.mjs";

// A submodule update can fetch, so a stalled transfer ends by itself (time-box.mjs).
const git = (repo, args) => {
  const env = { ...process.env, ...stallLimits() };
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true, timeout: timeLeft(), env });
};

// A checkout has submodules only where its HEAD tracks a `.gitmodules` file.
// `git submodule` is a shell script on Windows, so a call that finds nothing to
// do still takes seconds there, and many more on a busy machine. Both
// functions below skip it when there is no such file.
// ASSUMPTION: `git submodule update` reads each submodule's path and URL from
// `.gitmodules`, so with no such file in the working tree it has nothing to
// update, and `foreach` has no submodule to visit.
const hasSubmodules = (repo) => existsSync(join(repo, ".gitmodules"));

// Both leave alone a submodule the checkout never initialized: a project
// that sets `worktree.initSubmodules: false` (README, "worktree-cleanup")
// keeps its worktrees free of submodule clones.

// Checks out each initialized submodule, nested ones too, at the commit HEAD
// records, fetching it when the clone lacks it. A submodule with its own
// uncommitted edits that the move would overwrite stops this with git's
// error, so no edit is lost without a trace. A repository with no
// submodules is a no-op.
export function syncSubmodules(repo) {
  if (hasSubmodules(repo)) {
    git(repo, ["submodule", "update", "--recursive", "-q"]);
  }
}

// Puts every initialized submodule back at the commit HEAD records and drops
// what it held beyond that: edits to tracked files, untracked files, and a
// checked out commit other than the recorded one. Ignored files stay, as the
// outer repository's `git clean -fdq` leaves them. A repository with no
// submodules is a no-op.
export function discardSubmodules(repo) {
  if (!hasSubmodules(repo)) {
    return;
  }
  git(repo, ["submodule", "update", "--recursive", "--force", "-q"]);
  git(repo, ["submodule", "foreach", "--quiet", "--recursive", "git clean -fdq"]);
}
