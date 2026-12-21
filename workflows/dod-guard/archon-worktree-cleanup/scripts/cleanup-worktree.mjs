// Whether removing one worktree loses anything, and the emptying of its
// submodules that lets Archon remove it.

import { existsSync, readdirSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { branchLoss } from "./unpushed.mjs";
import { gitOut, lines, samePath, inside } from "./cleanup-git.mjs";

const GITLINK = /^160000 [0-9a-f]+ \d+\t(.+)$/u;

// Every worktree of the repository at `repo`, its main checkout first: the
// path, the branch it has out (null when detached) and why it is locked (null
// when it is not, "" for a lock with no reason).
export function worktreeList(git, repo) {
  const entries = [];
  for (const line of lines(gitOut(git, repo, ["worktree", "list", "--porcelain"]))) {
    if (line.startsWith("worktree ")) {
      entries.push({ path: line.slice("worktree ".length), branch: null, lockReason: null });
    } else if (line.startsWith("branch ")) {
      entries.at(-1).branch = line.slice("branch ".length).replace(/^refs\/heads\//u, "");
    } else if (line === "locked" || line.startsWith("locked ")) {
      entries.at(-1).lockReason = line.slice("locked".length).trim();
    }
  }
  return entries;
}

function linkedWorktree(git, repo, path) {
  const entries = worktreeList(git, repo);
  const index = entries.findIndex((entry) => samePath(entry.path, path));
  return index > 0 ? entries[index] : null;
}

function initializedSubmodules(git, dir) {
  return lines(gitOut(git, dir, ["ls-files", "--stage"]))
    .map((line) => GITLINK.exec(line)?.[1])
    .filter((path) => path !== undefined && existsSync(join(dir, path, ".git")));
}

// Why removing this submodule, or one nested in it, would lose work, or null.
function submoduleLoss(git, dir, name) {
  const status = lines(
    gitOut(git, dir, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  );
  if (status.length > 0) {
    return `submodule ${name} has uncommitted changes (${status[0].trim()})`;
  }
  // A submodule whose clone never finished has no HEAD yet. It has no checked
  // out commit to be missing from a remote, but a branch of its own could.
  const born = git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"]).status === 0;
  const unpushed = lines(gitOut(git, dir, ["rev-list", ...(born ? ["HEAD"] : []), "--branches", "--not", "--remotes"]));
  if (unpushed.length > 0) {
    return `submodule ${name} has ${unpushed.length} commit(s) on no remote`;
  }
  if (lines(gitOut(git, dir, ["stash", "list"])).length > 0) {
    return `submodule ${name} has a stash`;
  }
  for (const nested of initializedSubmodules(git, dir)) {
    const loss = submoduleLoss(git, join(dir, nested), `${name}/${nested}`);
    if (loss) return loss;
  }
  return null;
}

export const NO_GIT_ENTRY = "the folder has no .git entry, so git cannot check its files";

// Why a worktree git first refused on the second pass is left for the next run.
export const LATE = "it became removable during this run, so the next run empties its submodules";

// Why this worktree must stay, or null when removing it loses nothing. A
// locked worktree stays, unless `lockAllowed` accepts the reason it is locked
// for (launchfailed-settle.mjs allows the lock Archon puts on while it builds).
export function keepReason(git, { repo, path }, { lockAllowed = () => false } = {}) {
  if (!isAbsolute(repo) || !isAbsolute(path) || !existsSync(path)) {
    return `${path} is not a worktree folder on this machine`;
  }
  const entry = linkedWorktree(git, repo, path);
  if (!entry) {
    return `${path} is not a linked worktree of ${repo}`;
  }
  // Without its .git entry the folder is no worktree, and git would answer
  // every check below for whichever repository encloses it (~/.archon is one).
  if (!existsSync(join(path, ".git"))) {
    return NO_GIT_ENTRY;
  }
  if (entry.lockReason !== null && !lockAllowed(entry.lockReason)) {
    return "the worktree is locked";
  }
  const status = lines(
    gitOut(git, path, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  );
  if (status.length > 0) {
    return `uncommitted changes (${status[0].trim()})`;
  }
  for (const name of initializedSubmodules(git, path)) {
    const loss = submoduleLoss(git, join(path, name), name);
    if (loss) return loss;
  }
  return null;
}

// The check command's answer for one worktree. A sweep only meets worktrees
// whose branch merged, so keepReason leaves the branch's own commits alone,
// but an operator who reads `removable: true` may delete the worktree by hand.
// So this also keeps a worktree whose branch holds a commit no remote has, and
// names the commits (unpushed.mjs).
export function checkWorktree(git, { repo, path }) {
  const reason = keepReason(git, { repo, path }) ?? branchLoss(git, path);
  return { path, removable: reason === null, reason };
}

// Empties each submodule folder and drops the worktree's private submodule
// clones under <its git dir>/modules, which leaves every submodule as git
// leaves one never initialized. The main checkout's submodules live under the
// common git dir and stay.
export function deinitialize(git, { path }) {
  const gitDir = gitOut(git, path, ["rev-parse", "--absolute-git-dir"]).trim();
  const commonDir = resolve(path, gitOut(git, path, ["rev-parse", "--git-common-dir"]).trim());
  if (!inside(join(commonDir, "worktrees"), gitDir)) {
    throw new Error(`${path} has its git dir at ${gitDir}, outside ${commonDir}/worktrees`);
  }
  for (const name of initializedSubmodules(git, path)) {
    const folder = join(path, name);
    if (!inside(path, folder)) {
      throw new Error(`submodule path ${name} leaves the worktree`);
    }
    for (const child of readdirSync(folder)) {
      rmSync(join(folder, child), { recursive: true, force: true });
    }
  }
  rmSync(join(gitDir, "modules"), { recursive: true, force: true });
  const left = lines(
    gitOut(git, path, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  );
  if (left.length > 0) {
    throw new Error(`${path} is not clean after its submodules were emptied (${left[0].trim()})`);
  }
}
