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
// sessions, each script that moves a checkout runs it after the move and goes
// on when npm fails, and the stage rules tell a session to run it after its own. It installs only where
// node_modules came from another lockfile (deps-state.mjs). A repository
// without a package.json at its root is not touched.
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { installPlan } from "./deps-plan.mjs";
import { RETRY_PAUSES_MS, runNpm, runUntilReached, sleep } from "./deps-run.mjs";
import { stampInstall } from "./deps-state.mjs";
import { keepIgnored, listed, removeModules } from "./deps-tree.mjs";

export { installPlan, RETRY_PAUSES_MS, runNpm };

// npm itself failed, which a script that moved the checkout runs on from.
class NpmFailed extends Error {}

function failure(command, result) {
  const why = result.error || `exit code ${result.status}`;
  const after = result.tries > 1 ? ` after ${result.tries} tries` : "";
  return new NpmFailed(`${command} failed (${why})${after}; its output is above`);
}

// An install that leaves a path git lists stops whatever ran it: the task's
// changed-files check would take it for the task's own edit.
function refuseStray(repo, before, command) {
  const stray = listed(repo).filter((line) => !before.includes(line));
  if (stray.length === 0) return;
  const some = stray.slice(0, 5).join(", ");
  throw new Error(
    `${command} left ${stray.length} path(s) in git status (${some}), ` +
      "which the task's changed-files check would count as its own",
  );
}

// A tree npm gave up on goes. One it built is stamped and kept ignored.
function settleTree(repo, plan, failed) {
  if (failed) return removeModules(repo);
  if (plan.lockText !== undefined) stampInstall(repo, plan.lockText);
  return keepIgnored(repo);
}

// Installs the project's dependencies when it is an npm project whose
// node_modules does not match its lockfile, and says what it did. A failed
// install fails the node with npm's error, never a task on a tree that cannot
// run its checks, once a network that stayed down through every pause has had
// its tries. It also removes node_modules, so no check passes on another
// branch's packages and no later run takes a half-built tree for installed.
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
  const failed = result.status !== 0;
  settleTree(repo, plan, failed);
  refuseStray(repo, before, command);
  if (failed) throw failure(command, result);
  return { state: "installed", reason: `${command} ran in ${repo}` };
}

// The install of a script that has just moved the checkout. A branch that
// does not install must still be reached, or no stage could repair it, so a
// failed npm command comes back as a note instead of stopping the script.
// Returns that note, or "".
export function installAfterMove(options) {
  try {
    installDependencies(options);
    return "";
  } catch (error) {
    if (!(error instanceof NpmFailed)) throw error;
    return `${error.message}. node_modules was removed.`;
  }
}

runCli({
  url: import.meta.url,
  name: "deps.mjs",
  required: ["repo"],
  commands: {
    install: ({ repo }) => JSON.stringify(installDependencies({ repo })),
  },
});
