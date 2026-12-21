// What an install of deps.mjs leaves in the checkout: the paths git lists,
// and the node_modules it keeps ignored or takes away.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

function git(repo, args) {
  const result = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
  });
  return { status: result.status, out: (result.stdout ?? "").trim() };
}

// Every path git lists as changed or untracked, as porcelain lines.
export function listed(repo) {
  const result = git(repo, ["status", "--porcelain=v1", "-uall"]);
  if (result.status !== 0) {
    throw new Error("git status failed in the task's worktree");
  }
  return result.out.split(/\r?\n/u).filter(Boolean);
}

// The task's changed-files check lists untracked files too, so a
// node_modules that the repository does not ignore would count as the
// task's own. Such a repository gets a local exclude, which is no tracked
// change.
export function keepIgnored(repo) {
  if (!existsSync(join(repo, "node_modules"))) return;
  if (git(repo, ["check-ignore", "-q", "node_modules"]).status === 0) return;
  const where = ["rev-parse", "--path-format=absolute", "--git-path"];
  const exclude = git(repo, [...where, "info/exclude"]).out;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, "/node_modules/\n");
}

// A link in node_modules is removed itself, never the folder it points to.
export function removeModules(repo) {
  rmSync(join(repo, "node_modules"), {
    recursive: true,
    force: true,
    // Windows lets go of a file a moment after the process in it has ended.
    maxRetries: 10,
    retryDelay: 100,
  });
}
