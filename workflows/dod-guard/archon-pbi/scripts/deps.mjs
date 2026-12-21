// Brings an npm project's dependencies in a run's worktree in line with the
// lockfile the checkout holds.
//
// A new Archon worktree holds only what git tracks, so it has no
// node_modules, and a task's first check fails on a package it cannot find
// (build run for TychoHenzen/dod-guard#1183: `npm run test:ci-scripts`
// failed 3 of 64 tests, and passed 84 of 84 after `npm ci` with no source
// change). A switch to another branch leaves node_modules as it was, so a
// check there can pass against the last branch's packages (run 51c887ef:
// minimatch 11.0.11 locked, 10.2.5 installed). pbi-task runs this before its
// sessions, each script that moves a checkout runs it after the move, and the
// stage rules tell a session to run it after its own. It installs only where
// node_modules came from another lockfile (deps-state.mjs). A repository
// without a package.json at its root is not touched.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { installPlan } from "./deps-plan.mjs";
import { RETRY_PAUSES_MS, runNpm, runUntilReached, sleep } from "./deps-run.mjs";
import { stampInstall } from "./deps-state.mjs";

export { installPlan, RETRY_PAUSES_MS, runNpm };

function git(repo, args) {
  const result = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
  });
  return { status: result.status, out: (result.stdout ?? "").trim() };
}

// Every path git lists as changed or untracked, as porcelain lines.
function listed(repo) {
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
function keepIgnored(repo) {
  if (!existsSync(join(repo, "node_modules"))) return;
  if (git(repo, ["check-ignore", "-q", "node_modules"]).status === 0) return;
  const where = ["rev-parse", "--path-format=absolute", "--git-path"];
  const exclude = git(repo, [...where, "info/exclude"]).out;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, "/node_modules/\n");
}

function failure(command, result) {
  const why = result.error || `exit code ${result.status}`;
  const after = result.tries > 1 ? ` after ${result.tries} tries` : "";
  return new Error(`${command} failed (${why})${after}; its output is above`);
}

// Installs the project's dependencies when it is an npm project whose
// node_modules does not match its lockfile, and says what it did. A failed install fails the node with
// npm's error, never a task on a tree that cannot run its checks, once a
// network that stayed down through every pause has had its tries. So does
// an install that leaves a path git lists: the task's changed-files check
// would take it for the task's own edit.
export function installDependencies({
  repo,
  run = runNpm,
  pauses = RETRY_PAUSES_MS,
  pause = sleep,
}) {
  const plan = installPlan(repo);
  if (plan.skip) return { state: "skipped", reason: plan.skip };
  const before = listed(repo);
  const result = runUntilReached({ repo, args: plan.args, run, pauses, pause });
  const command = `npm ${plan.args[0]}`;
  if (result.status !== 0) throw failure(command, result);
  if (plan.lockText !== undefined) stampInstall(repo, plan.lockText);
  keepIgnored(repo);
  const stray = listed(repo).filter((line) => !before.includes(line));
  if (stray.length > 0) {
    const some = stray.slice(0, 5).join(", ");
    throw new Error(
      `${command} left ${stray.length} path(s) in git status (${some}), ` +
        "which the task's changed-files check would count as its own",
    );
  }
  return { state: "installed", reason: `${command} ran in ${repo}` };
}

runCli({
  url: import.meta.url,
  name: "deps.mjs",
  required: ["repo"],
  commands: {
    install: ({ repo }) => JSON.stringify(installDependencies({ repo })),
  },
});
