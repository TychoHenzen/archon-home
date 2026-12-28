// What the pbi commands read about the run's own checkout and do to it: the
// paths git reports changed, whether the checkout is one a run may work in,
// and the delivery branch a run lets go of when it ends.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { timeLeft } from "../../archon-shared/scripts/time-box.mjs";
import { repositoryOf } from "./repository.mjs";

export const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();
const workerBranchFile = (dir) => join(dir, "worker-branch");
const isWorkerBranch = (branch) => /^archon\/task-pbi-[a-z-]+-[0-9a-f]{8}$/u.test(branch);

export function rememberWorkerBranch(repo, dir) {
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!isWorkerBranch(branch)) return;
  try {
    writeFileSync(workerBranchFile(dir), branch, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || readFileSync(workerBranchFile(dir), "utf8") !== branch) throw error;
  }
}

// A step switches branches and keeps whatever it leaves uncommitted, so a run
// in the person's own checkout would move it off their branch or take their
// edits for its own. Only a linked worktree, such as the one
// `archon workflow run --branch` makes, has a git dir apart from the common one.
export function inPlaceProblem({ repo, gitDir, commonDir }) {
  if (resolve(gitDir) !== resolve(commonDir)) {
    return "";
  }
  return (
    `this run works in ${repo} itself, where its steps switch branches and keep what they leave; ` +
    "start it with --branch <name> so it runs in a worktree of its own"
  );
}

// goal-sdlc "Tool availability", for every queue: a GitHub repository the
// run's token can read, a worktree of the run's own, and a clean checkout,
// because settle reads every path a step leaves as that step's. Returns the
// repository's owner/name.
export function checkoutReady() {
  const repo = process.cwd();
  const repository = repositoryOf(repo);
  const blocked = inPlaceProblem({
    repo,
    gitDir: run("git", ["rev-parse", "--absolute-git-dir"], repo),
    commonDir: run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], repo),
  });
  if (blocked) {
    throw new Error(blocked);
  }
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    throw new Error(`checkout is not clean; a step would take these paths for its own: ${dirty.join(", ")}`);
  }
  return repository;
}

// A queue's tick runs in the repository's own checkout, with no worktree of
// its own (archon-shared/scripts/worker.mjs): it only reads GitHub, so it
// needs the repository its token can read, and nothing of the checkout. The
// worker run it starts proves the rest (checkoutReady), in its own worktree.
export function repositoryReady() {
  return waitOutOutage(() => repositoryOf(process.cwd()));
}

// Archon keeps a run's worktree after the run, and git lets no other worktree
// switch to a branch this one has checked out, so a delivery branch left here
// would stop the next queue's step on that root. Return to the branch Archon
// assigned; legacy in-place runs have no assigned branch. Returns the branch
// let go, or "".
export function releaseBranch(repo, dir) {
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith("codex/")) {
    return "";
  }
  const file = dir && workerBranchFile(dir);
  const worker = file && existsSync(file) ? readFileSync(file, "utf8") : undefined;
  if (worker === undefined) {
    run("git", ["switch", "--detach", "-q"], repo);
  } else {
    if (!isWorkerBranch(worker)) throw new Error("invalid saved Archon worker branch");
    if (changedPaths(repo).length) throw new Error("checkout is not clean; leaving edits on the delivery branch");
    run("git", ["switch", "--no-guess", "--no-overwrite-ignore", "-q", worker], repo);
  }
  return branch;
}

// A branch that will not let go must not cost the run its report or its
// park, so its error becomes a problem in the report instead.
export function letGo(repo, dir) {
  try {
    return { released: releaseBranch(repo, dir), problem: "" };
  } catch (error) {
    return { released: "", problem: `the delivery branch stayed checked out here: ${error.message.trim()}` };
  }
}

// A porcelain status of R (renamed) or C (copied) carries a second path field.
const TWO_PATHS = /[RC]/u;

// Every path git reports changed, untracked files one by one, and both sides of a rename.
export function changedPaths(repo) {
  const options = { cwd: repo, encoding: "utf8", timeout: timeLeft() };
  const fields = execFileSync("git", ["status", "--porcelain=v1", "-z", "-uall"], options)
    .split("\0")
    .filter(Boolean);
  const paths = [];
  for (let index = 0; index < fields.length; index += 1) {
    paths.push(fields[index].slice(3));
    if (TWO_PATHS.test(fields[index].slice(0, 2))) {
      index += 1;
      paths.push(fields[index]);
    }
  }
  return paths;
}
