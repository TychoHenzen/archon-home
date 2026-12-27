// Where the discovery and follow-up workers read the code: their worktree,
// advanced to the default branch's commit with its submodules and
// dependencies moved along, which leaves the checkout clean. The ticks leave
// this to the worker, since they have no worktree to move.
import { execFileSync } from "node:child_process";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { installAfterMove } from "./deps.mjs";
import { runProcess } from "./discoveries.mjs";

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export function prepareAtBase(repo, run = runProcess) {
  const args = ["repo", "view", "--json", "defaultBranchRef"];
  const view = ghJson(run, args, "reading the default branch");
  const branch = view.defaultBranchRef.name;
  git(["fetch", "-q", "origin", branch], repo);
  git(["merge", "--ff-only", "--no-overwrite-ignore", "-q", "FETCH_HEAD"], repo);
  const sha = git(["rev-parse", "HEAD"], repo);
  if (sha !== git(["rev-parse", "FETCH_HEAD"], repo)) {
    throw new Error(`the worker branch has commits not on origin/${branch}`);
  }
  syncSubmodules(repo);
  const note = installAfterMove({ repo });
  return { branch, sha, ...(note && { note }) };
}
