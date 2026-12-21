// What the sweep of dead runs (dead-runs.mjs) saves before it abandons a worker
// run (#214). Archon removes an abandoned run's worktree with every edit no
// commit records, and a run that was cut off mid-edit never reaches the
// settle step that keeps a stopped stage's edits (pbi-settle.mjs, kept.mjs). So
// the sweep keeps them the same way, as one commit on a pushed
// `kept/<issue>-<commit>` branch, and says in its log where they went. A queue
// never discards a stage's work.
//
// The commits on the run's own branch stay where they are: Archon keeps that
// branch.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { timeLeft, within } from "../../archon-shared/scripts/time-box.mjs";
import { changedPaths } from "./checkout.mjs";
import { keepLeftovers } from "./kept.mjs";

// A long list of lost files is cut to this many paths and a count.
const NAMED = 10;

// Naming the lost files after a failed save gets this long to read the status,
// whatever time the sweep had left.
const NAMING_MS = 15_000;

const gitIn = (dir, args) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true, timeout: timeLeft() }).trim();

const folderOf = (dir, name) => resolve(dir, gitIn(dir, ["rev-parse", name]));

// A linked worktree has a git folder of its own beside the repository's shared
// one. The project's own checkout does not, and Archon never removes that.
const isLinkedWorktree = (dir) => folderOf(dir, "--git-dir") !== folderOf(dir, "--git-common-dir");

const listed = (paths) =>
  paths.length > NAMED ? `${paths.slice(0, NAMED).join(", ")} and ${paths.length - NAMED} more` : paths.join(", ");

const files = (count) => `${count} unsaved ${count === 1 ? "file" : "files"}`;

// The issue a worker's worktree is on, or "" when it is on no issue's branch.
// ASSUMPTION: a stage that ended detached the worktree (checkout.mjs
// releaseBranch), and its edits then go to a branch named for the commit alone.
const issueOf = (worktree) => /^codex\/(\d+)-/u.exec(gitIn(worktree, ["branch", "--show-current"]))?.[1] ?? "";

// What the worktree still shows is what Archon's removal takes with it.
function stillThere(worktree, before) {
  try {
    return changedPaths(worktree);
  } catch {
    // ASSUMPTION: a status that cannot be read now leaves the first read as the best list.
    return before;
  }
}

function lostWith(worktree, before, error) {
  const lost = within(NAMING_MS, () => stillThere(worktree, before));
  const named = lost.length > 0 ? `, so ${files(lost.length)} are lost with the worktree: ${listed(lost)}` : "";
  const reason = String(error?.message ?? error).replace(/\s+/gu, " ").trim();
  return `its edits could not be saved (${reason})${named}`;
}

// The paths the run's worktree holds changes to. The project's own checkout
// and a worktree that is gone hold none that Archon's removal takes.
function unsaved(worktree) {
  if (!worktree || !existsSync(worktree) || !isLinkedWorktree(worktree)) {
    return [];
  }
  return changedPaths(worktree);
}

// Saves the edits that the run's worktree holds, in `ms` milliseconds at most,
// and returns the sentence for the sweep's log: where they are kept, or why
// they could not be and which files are lost with the worktree. A save that
// stalls on a git call, a push most likely, counts as one that failed. Returns
// "" when there is nothing to save, and never throws, so a save that fails
// never leaves the run un-abandoned.
export function keepDeadWork({ workflow, worktree }, ms) {
  let paths = [];
  try {
    return within(ms, () => {
      paths = unsaved(worktree);
      if (paths.length === 0) {
        return "";
      }
      const { sha, branch } = keepLeftovers(worktree, { issue: issueOf(worktree), owner: workflow });
      return `its ${files(paths.length)} are kept as ${sha.slice(0, 12)} on ${branch}`;
    });
  } catch (error) {
    return lostWith(worktree, paths, error);
  }
}
