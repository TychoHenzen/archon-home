// What a queue does with the half-done edits of a stage that stopped (#88).
// They never reach the issue's branch, where the next run, the step plans and
// the pull request all take them for finished work: a rerun then found its
// own step plan already half carried out and reported a plan defect, which
// sent a correct plan back to refinement (CardCleaner #538). The edits go to
// a pushed `kept/<issue>-<commit>` branch instead (publish.mjs keptName), and
// the checkout is left clean, so the next stage redoes the cut-off task from
// the start of its step plan. kept-undo.mjs deals with the commits that a
// queue run before #88 left on an issue's branch.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { keptName } from "./publish.mjs";
import { git, pushTo } from "./refs.mjs";

export const keptSubject = (issue, owner) =>
  `Keep the unfinished work${issue ? ` on #${issue}` : ""} after ${owner} stopped`;

const gitPath = (repo, name) =>
  resolve(repo, git(repo, ["rev-parse", "--git-path", name]));

// The commit that holds everything the checkout has changed, built with a
// scratch copy of the index, so neither the branch, the index nor the files
// move. `git add -A` takes in untracked files, deletions and a merge
// conflict's markers as they are, the way `git commit -a` would.
function snapshot(repo, { issue, owner }) {
  const real = gitPath(repo, "index");
  const scratch = gitPath(repo, "kept-index");
  const env = { GIT_INDEX_FILE: scratch };
  try {
    if (existsSync(real)) {
      copyFileSync(real, scratch);
    }
    git(repo, ["add", "-A"], env);
    const tree = git(repo, ["write-tree"], env);
    const message = keptSubject(issue, owner);
    return git(repo, ["commit-tree", tree, "-p", "HEAD", "-m", message]);
  } finally {
    rmSync(scratch, { force: true });
  }
}

// What `git status` still shows, one `<code> <path>` entry per path.
const stillChanged = (repo) =>
  git(repo, ["status", "--porcelain", "-uall"])
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

// Pushes the kept commit and reads it back from GitHub. A push that fails
// leaves every edit where it was, and the commit on the local branch.
function pushKept(repo, { sha, branch }) {
  try {
    pushTo(repo, sha, branch);
  } catch (error) {
    const kept =
      "the edits are still in the checkout, and " +
      `commit ${sha} holds them on the local branch ${branch}`;
    throw new Error(`${error.message}; ${kept}`, { cause: error });
  }
}

// Puts the checkout's edits on a new pushed kept/ branch, then makes the
// checkout match HEAD again. `issue` is empty for a checkout that is on no
// issue's branch, and the branch is then named for the commit alone. Returns
// `{ sha, branch }`. The checkout is only
// cleaned once GitHub is read back with the commit.
// An edit that `add -A` cannot record, one inside a submodule or inside a
// nested repository, stays in the checkout, and this throws naming its path,
// so the stop is never reported as saved when it is not.
export function keepLeftovers(repo, { issue, owner }) {
  const sha = snapshot(repo, { issue, owner });
  const branch = keptName(issue, sha);
  git(repo, ["update-ref", `refs/heads/${branch}`, sha]);
  pushKept(repo, { sha, branch });
  // ASSUMPTION: with GitHub holding the commit, this loses nothing that the
  // commit records. `clean` without -x leaves the ignored files and any
  // nested repository where they are, and the submodule sync leaves edits
  // inside a submodule, so the status read below finds what they left.
  git(repo, ["reset", "-q", "--hard", "HEAD"]);
  git(repo, ["clean", "-fdq"]);
  syncSubmodules(repo);
  git(repo, ["update-ref", "-d", `refs/heads/${branch}`]);
  const left = stillChanged(repo);
  if (left.length > 0) {
    throw new Error(
      `commit ${sha} on ${branch} holds the edits this repository records, ` +
        `but the checkout still shows ${left.join(", ")}: edits inside a ` +
        "submodule or a nested repository are in no commit of this " +
        "repository, so they stay where they are",
    );
  }
  return { sha, branch };
}
