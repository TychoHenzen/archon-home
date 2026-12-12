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
// be lost: the checks of cleanup.mjs's keepReason, and no commit of the
// worktree's own on no remote. A worktree whose run is still live, or that
// fails a check, stays, and the report lists it under `kept` with the reason.
import { isAbsolute } from "node:path";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { keepReason, REPORTS, runArchon, runGit, saveReport, worktreeList } from "./cleanup.mjs";
import { LIVE } from "./prune.mjs";

// The lock note, up to the id after it.
export const SETUP_LOCK = /^archon: worktree setup in progress\b/u;
const setupLock = (note) => SETUP_LOCK.test(note);

// ASSUMPTION: Archon names a run's worktree folder task-<workflow name>-<the
// first 8 hex digits of the run id>, as the 13 worktrees of CardCleaner on
// 2026-12-12 were named; no Archon source was at hand to confirm it.
const RUN_FOLDER = /^task-(.+)-([0-9a-f]{8})$/u;

// The run statuses whose run will never build in its worktree again.
const ENDED = new Set(["failed", "cancelled"]);

const segments = (path) => path.split(/[\\/]/u).filter((part) => part !== "");

// ASSUMPTION: Archon puts a worktree at worktrees/<its branch name>, so the
// branch it made for the worktree is the last two segments of the path
// (archon/task-pbi-refine-queue-f7e3d957). A branch of another name is
// someone else's work and stays.
const madeBranch = (path) => segments(path).slice(-2).join("/");

// The checkout of each repository Archon has registered.
export function registeredRepos(archon) {
  const { projects = [] } = archonJson((_command, args) => archon(args), ["project", "list", "--json"]);
  return projects
    .filter(({ kind, default_cwd: cwd }) => kind === "repo" && typeof cwd === "string" && isAbsolute(cwd))
    .map(({ default_cwd: cwd }) => cwd);
}

// Archon's word on the run whose id starts with `prefix`: { id, status,
// workflow } from its record, { none } when it has no such run, or { unknown }
// with why it could not say.
export function runOf(archon, prefix) {
  let record;
  try {
    record = archonJson((_command, args) => archon(args), ["workflow", "get", prefix, "--json"]);
  } catch (error) {
    return error.archonError === "not_found" ? { none: true } : { unknown: error.message };
  }
  if (typeof record?.id !== "string" || !record.id.startsWith(prefix) || typeof record.status !== "string") {
    return { unknown: `Archon's record has no run that starts with ${prefix}` };
  }
  return { id: record.id, status: record.status, workflow: record.workflow_name };
}

// Whether the run that built the worktree in `folder` is gone for good:
// { run, ended } with how it ended, or { keep } with why the worktree stays.
// ASSUMPTION: Archon writes a run's record before it builds the run's
// worktree (run f7e3d957 started at 21:38:52 and its checkout came minutes
// later), so a locked worktree whose run has no record is no build in progress.
function builder(archon, folder) {
  const named = RUN_FOLDER.exec(folder);
  if (!named) return { keep: `its folder name ${folder} does not name a run` };
  const [, workflow, prefix] = named;
  const found = runOf(archon, prefix);
  if (found.unknown) return { keep: `Archon could not say what became of run ${prefix}: ${found.unknown}` };
  if (found.none) return { run: prefix, ended: "no record" };
  if (found.workflow !== workflow) return { keep: `Archon's run ${found.id} is a ${found.workflow} run, not ${workflow}` };
  if (ENDED.has(found.status)) return { run: found.id, ended: found.status };
  if (LIVE.has(found.status)) return { keep: `run ${found.id} is ${found.status}` };
  return { keep: `run ${found.id} is ${found.status}, which is neither ended nor live` };
}

// Why the worktree's own branch holds work no remote has, or null. keepReason
// checks the submodules and the files; this is the commit of the worktree.
function branchLoss(git, path) {
  const result = git(path, ["rev-list", "HEAD", "--not", "--remotes"]);
  if (result.status !== 0) return `git cannot list its commits: ${result.stderr.trim()}`;
  const count = result.stdout.split(/\r?\n/u).filter((line) => line.trim() !== "").length;
  return count > 0 ? `its branch has ${count} commit(s) on no remote` : null;
}

// One locked worktree: kept with its reason, or removed with its branch.
function settle({ repo, entry }, { archon, git }, report) {
  const label = entry.branch ?? madeBranch(entry.path);
  try {
    const found = builder(archon, segments(entry.path).at(-1));
    const reason =
      found.keep ??
      keepReason(git, { repo, path: entry.path }, { lockAllowed: setupLock }) ??
      branchLoss(git, entry.path);
    if (reason) {
      report.kept.push({ branch: label, path: entry.path, reason });
      return;
    }
    const gone = git(repo, ["worktree", "remove", "--force", "--force", entry.path]);
    if (gone.status !== 0) throw new Error(`git worktree remove failed: ${gone.stderr.trim()}`);
    const removed = { branch: label, path: entry.path, run: found.run, ended: found.ended, branchDeleted: false };
    report.removed.push(removed);
    // The branch's commits are all on a remote, as branchLoss just showed.
    if (entry.branch === madeBranch(entry.path)) {
      const deleted = git(repo, ["branch", "-D", entry.branch]);
      removed.branchDeleted = deleted.status === 0;
      if (!removed.branchDeleted) {
        throw new Error(`removed the worktree, but git could not delete its branch: ${deleted.stderr.trim()}`);
      }
    }
  } catch (error) {
    report.failed.push({ branch: label, path: entry.path, error: error.message });
  }
}

export function removeLeftBehind({ archon = runArchon, git = runGit } = {}) {
  const report = { removed: [], kept: [], failed: [] };
  for (const repo of registeredRepos(archon)) {
    let locked;
    try {
      locked = worktreeList(git, repo)
        .slice(1)
        .filter(({ lockReason }) => lockReason !== null && setupLock(lockReason));
    } catch (error) {
      report.failed.push({ branch: null, path: repo, error: error.message });
      continue;
    }
    for (const entry of locked) settle({ repo, entry }, { archon, git }, report);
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
      return { out: JSON.stringify(report, null, 2), code: report.failed.length > 0 ? 1 : 0 };
    },
  },
});
