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
//
// The install reads the registry, so a dropped network fails it, as it
// failed whole AI nodes in December 2026 (ENOTFOUND). An install that
// failed with npm's own network error is run again after the pauses below,
// which wait out the same outage of about seven minutes that the AI nodes
// of pbi-task wait out. Any other failure ends the node at once.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { installedFrom, stampInstall } from "./deps-state.mjs";

// `npm ci` installs from these, from the first one that is there.
const NPM_LOCKS = ["npm-shrinkwrap.json", "package-lock.json"];
// Another package manager's lockfile: that project is not installed here.
const OTHER_LOCKS = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const QUIET = ["--no-audit", "--no-fund"];

// ASSUMPTION: npm words a registry it cannot reach with one of these codes,
// or with a line that starts "npm error network" ("npm ERR! network" before
// npm 7), as it did in the failed runs. A failure with none of them, such
// as a lockfile that disagrees with package.json, is not retried.
const NETWORK_FAILURE =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ESOCKETTIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b|^npm (?:error|ERR!) network\b/mu;
// 30, 60, 120 and 240 seconds, so an install keeps inside its node's timeout.
export const RETRY_PAUSES_MS = [30000, 60000, 120000, 240000];
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const has = (repo, ...path) => existsSync(join(repo, ...path));
const found = (repo, names) => names.find((name) => has(repo, name));

// What to run where npm's own lockfile is `lock`: `npm ci`, unless
// node_modules was installed from it.
function lockedPlan(repo, lock) {
  const lockText = readFileSync(join(repo, lock), "utf8");
  if (installedFrom(repo, lockText)) {
    return { skip: `node_modules is already installed from ${lock}` };
  }
  return { args: ["ci", ...QUIET], lockText };
}

// What to run in the checkout: { skip } with the reason, or { args }, the
// arguments of the one npm command, and { lockText }, the lockfile it installs
// from. `npm install` runs only where there is no lockfile and no
// node_modules, and then writes no lockfile, so it changes no tracked file.
export function installPlan(repo) {
  if (!has(repo, "package.json")) {
    return { skip: "no package.json at the root, so not an npm project" };
  }
  const lock = found(repo, NPM_LOCKS);
  if (lock) return lockedPlan(repo, lock);
  if (has(repo, "node_modules", ".package-lock.json")) {
    return { skip: "node_modules is already installed, with no npm lockfile" };
  }
  const other = found(repo, OTHER_LOCKS);
  if (other) return { skip: `${other} names a package manager other than npm` };
  return { args: ["install", "--no-package-lock", ...QUIET] };
}

// npm's output goes to stderr, so the node's stdout stays the one line
// this prints. Its own errors are read here, to tell a dropped network from
// a failure that no wait cures, and then passed on to stderr. The arguments
// are constants, so the shell (which Windows needs to start npm.cmd) takes
// nothing from outside.
export function runNpm(repo, args) {
  const result = spawnSync(`npm ${args.join(" ")}`, {
    cwd: repo,
    shell: true,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ["ignore", 2, "pipe"],
    windowsHide: true,
  });
  const output = result.stderr ?? "";
  process.stderr.write(output);
  return {
    status: result.status ?? 1,
    error: result.error?.message ?? "",
    output,
  };
}

// The install is synchronous, so a pause blocks the thread.
function sleep(milliseconds) {
  const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  Atomics.wait(cell, 0, 0, milliseconds);
}

// Runs npm, and runs it again after each pause while it fails with a network
// error. The last try's result comes back as it is. Only an install comes
// through here, so a second run repeats nothing but the download.
function runUntilReached({ repo, args, run, pauses, pause }) {
  let result = run(repo, args);
  let tries = 1;
  for (const milliseconds of pauses) {
    if (result.status === 0 || !NETWORK_FAILURE.test(result.output ?? "")) break;
    process.stderr.write(
      `npm ${args[0]} could not reach the network; trying again in ${milliseconds / 1000} seconds\n`,
    );
    pause(milliseconds);
    result = run(repo, args);
    tries += 1;
  }
  return { ...result, tries };
}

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
  if (!has(repo, "node_modules")) return;
  if (git(repo, ["check-ignore", "-q", "node_modules"]).status === 0) return;
  const where = ["rev-parse", "--path-format=absolute", "--git-path"];
  const exclude = git(repo, [...where, "info/exclude"]).out;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, "/node_modules/\n");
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
  if (result.status !== 0) {
    const why = result.error || `exit code ${result.status}`;
    const after = result.tries > 1 ? ` after ${result.tries} tries` : "";
    throw new Error(`${command} failed (${why})${after}; its output is above`);
  }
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
