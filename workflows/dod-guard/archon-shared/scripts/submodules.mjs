// Keeps a checkout's submodules at the commits its HEAD records. Git moves
// only the outer repository on a switch, merge or reset, so each submodule
// stays where the last branch left it. The checkout then looks dirty, and a
// later `git add -A` commits that old pointer over the branch's own, which
// undoes whatever submodule change the branch carried. Every script that
// moves HEAD or throws away a stage's edits calls one of these afterwards.
import { execFileSync } from "node:child_process";

const git = (repo, args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });

// Checks out each submodule, nested ones too, at the commit HEAD records,
// fetching it when the clone lacks it. A submodule with its own uncommitted
// edits that the move would overwrite stops this with git's error, so no
// edit is lost without a trace. A repository with no submodules is a no-op.
export function syncSubmodules(repo) {
  git(repo, ["submodule", "update", "--init", "--recursive", "-q"]);
}

// Puts every submodule back at the commit HEAD records and drops what it
// held beyond that: edits to tracked files, untracked files, and a checked
// out commit other than the recorded one. Ignored files stay, as the outer
// repository's `git clean -fdq` leaves them.
export function discardSubmodules(repo) {
  git(repo, ["submodule", "update", "--init", "--recursive", "--force", "-q"]);
  git(repo, ["submodule", "foreach", "--quiet", "--recursive", "git clean -fdq"]);
}
