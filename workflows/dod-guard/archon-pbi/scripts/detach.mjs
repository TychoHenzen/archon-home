// Where the discovery and follow-up workers read the code: their worktree,
// detached at the default branch's commit with its submodules and
// dependencies moved along, which leaves the checkout clean. The ticks leave
// this to the worker, since they have no worktree to move.
import { execFileSync } from "node:child_process";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { installAfterMove } from "./deps.mjs";
import { runProcess } from "./discoveries.mjs";

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export function detachAtBase(repo, run = runProcess) {
  const args = ["repo", "view", "--json", "defaultBranchRef"];
  const view = ghJson(run, args, "reading the default branch");
  const branch = view.defaultBranchRef.name;
  git(["fetch", "-q", "origin", branch], repo);
  git(["switch", "--detach", "-q", `origin/${branch}`], repo);
  syncSubmodules(repo);
  const note = installAfterMove({ repo });
  return { branch, sha: git(["rev-parse", "HEAD"], repo), ...(note && { note }) };
}
