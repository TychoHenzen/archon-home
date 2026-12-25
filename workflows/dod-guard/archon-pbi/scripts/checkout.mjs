// What the pbi commands read about the run's own checkout and do to it: the
// paths git reports changed, whether the checkout is one a run may work in,
// and the delivery branch a run lets go of when it ends.
import { execFileSync } from "node:child_process";
import { basename, resolve } from "node:path";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { timeLeft } from "../../archon-shared/scripts/time-box.mjs";
import { repositoryOf } from "./repository.mjs";

export const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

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

// Archon keeps the run's worktree after the run, and another worker cannot
// switch to a delivery branch this one still has checked out. Detaching
// releases that branch; switching back to Archon's worktree branch keeps the
// run attached for terminal handling. The worktree branch uses its folder's
// name. Returns the delivery branch let go, or "".
export function releaseBranch(repo) {
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith("codex/")) {
    return "";
  }
  run("git", ["switch", "--detach", "-q"], repo);
  const owned = `archon/${basename(resolve(repo))}`;
  if (run("git", ["branch", "--list", "--format=%(refname:short)", "--", owned], repo) === owned) {
    run("git", ["switch", "-q", owned], repo);
  }
  return branch;
}

// A branch that will not let go must not cost the run its report or its
// park, so its error becomes a problem in the report instead.
export function letGo(repo) {
  try {
    return { released: releaseBranch(repo), problem: "" };
  } catch (error) {
    const reason = "branch release or run branch restoration failed";
    return { released: "", problem: `${reason}: ${error.message.trim()}` };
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
