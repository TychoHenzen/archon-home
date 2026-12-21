// Whether removing one worktree loses anything, and the emptying of its
// submodules that lets Archon remove it.

import { existsSync, readdirSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { branchLoss } from "./unpushed.mjs";
import { gitOut, lines, samePath, inside } from "./cleanup-git.mjs";

const GITLINK = /^160000 [0-9a-f]+ \d+\t(.+)$/u;

function noteListLine(entries, line) {
  if (line.startsWith("worktree ")) {
    entries.push({ path: line.slice("worktree ".length), branch: null, lockReason: null });
    return;
  }
  if (line.startsWith("branch ")) {
    entries.at(-1).branch = line.slice("branch ".length).replace(/^refs\/heads\//u, "");
    return;
  }
  if (line === "locked" || line.startsWith("locked ")) {
    entries.at(-1).lockReason = line.slice("locked".length).trim();
  }
}

// Every worktree of the repository at `repo`, its main checkout first: the
// path, the branch it has out (null when detached) and why it is locked (null
// when it is not, "" for a lock with no reason).
export function worktreeList(git, repo) {
  const entries = [];
  for (const line of lines(gitOut(git, repo, ["worktree", "list", "--porcelain"]))) {
    noteListLine(entries, line);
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

// The paths with changes, untracked and submodule changes included.
const changesIn = (git, dir) =>
  lines(gitOut(git, dir, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]));

// Why removing this submodule would lose work of its own, or null.
function ownLoss(git, dir, name) {
  const status = changesIn(git, dir);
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
  return lines(gitOut(git, dir, ["stash", "list"])).length > 0 ? `submodule ${name} has a stash` : null;
}

// Why removing the submodules of `dir`, or one nested in them, would lose
// work, or null. `labelled` gives each the name the reason calls it.
function submodulesLoss(git, dir, labelled) {
  for (const path of initializedSubmodules(git, dir)) {
    const folder = join(dir, path);
    const name = labelled(path);
    const loss = ownLoss(git, folder, name) ?? submodulesLoss(git, folder, (nested) => `${name}/${nested}`);
    if (loss) return loss;
  }
  return null;
}

export const NO_GIT_ENTRY = "the folder has no .git entry, so git cannot check its files";

// Why a worktree git first refused on the second pass is left for the next run.
export const LATE = "it became removable during this run, so the next run empties its submodules";

// The linked worktree at `path`, or why there is none to judge.
function findEntry(git, { repo, path }) {
  if (!isAbsolute(repo) || !isAbsolute(path) || !existsSync(path)) {
    return { reason: `${path} is not a worktree folder on this machine` };
  }
  const entry = linkedWorktree(git, repo, path);
  return entry ? { entry } : { reason: `${path} is not a linked worktree of ${repo}` };
}

const lockHolds = ({ lockReason }, lockAllowed) => lockReason !== null && !lockAllowed(lockReason);

// Why the worktree's files or its submodules hold work a removal loses, or null.
function workReason(git, path) {
  const status = changesIn(git, path);
  return status.length > 0 ? `uncommitted changes (${status[0].trim()})` : submodulesLoss(git, path, (name) => name);
}

// Why this worktree must stay, or null when removing it loses nothing. A
// locked worktree stays, unless `lockAllowed` accepts the reason it is locked
// for (launchfailed-settle.mjs allows the lock Archon puts on while it builds).
export function keepReason(git, { repo, path }, { lockAllowed = () => false } = {}) {
  const { entry, reason } = findEntry(git, { repo, path });
  if (!entry) {
    return reason;
  }
  // Without its .git entry the folder is no worktree, and git would answer
  // every check below for whichever repository encloses it (~/.archon is one).
  if (!existsSync(join(path, ".git"))) {
    return NO_GIT_ENTRY;
  }
  if (lockHolds(entry, lockAllowed)) {
    return "the worktree is locked";
  }
  return workReason(git, path);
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

function emptySubmodule(worktree, name) {
  const folder = join(worktree, name);
  if (!inside(worktree, folder)) {
    throw new Error(`submodule path ${name} leaves the worktree`);
  }
  for (const child of readdirSync(folder)) {
    rmSync(join(folder, child), { recursive: true, force: true });
  }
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
    emptySubmodule(path, name);
  }
  rmSync(join(gitDir, "modules"), { recursive: true, force: true });
  const left = changesIn(git, path);
  if (left.length > 0) {
    throw new Error(`${path} is not clean after its submodules were emptied (${left[0].trim()})`);
  }
}
