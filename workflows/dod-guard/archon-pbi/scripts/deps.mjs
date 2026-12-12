// Installs an npm project's dependencies in a pbi task's worktree before its
// first session.
//
// A new Archon worktree holds only what git tracks, so it has no
// node_modules, and a task's first check fails on a package it cannot find
// (build run for TychoHenzen/dod-guard#1183: `npm run test:ci-scripts`
// failed 3 of 64 tests, and passed 84 of 84 after `npm ci` with no source
// change). pbi-task runs this before its sessions, so no worker has to
// remember to install. A repository without a package.json at its root is
// not touched.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";

// `npm ci` installs from these.
const NPM_LOCKS = ["package-lock.json", "npm-shrinkwrap.json"];
// Another package manager's lockfile: that project is not installed here.
const OTHER_LOCKS = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const QUIET = ["--no-audit", "--no-fund"];

const has = (repo, ...path) => existsSync(join(repo, ...path));
const found = (repo, names) => names.find((name) => has(repo, name));

// What to run in the checkout: { skip } with the reason, or { args }, the
// arguments of the one npm command. `npm install` runs only where there is
// no lockfile, and then writes none, so it changes no tracked file.
export function installPlan(repo) {
  if (!has(repo, "package.json")) {
    return { skip: "no package.json at the root, so not an npm project" };
  }
  if (has(repo, "node_modules", ".package-lock.json")) {
    return { skip: "node_modules is already installed" };
  }
  if (found(repo, NPM_LOCKS)) return { args: ["ci", ...QUIET] };
  const other = found(repo, OTHER_LOCKS);
  if (other) return { skip: `${other} names a package manager other than npm` };
  return { args: ["install", "--no-package-lock", ...QUIET] };
}

// npm's output goes to stderr, so the node's stdout stays the one line
// this prints. The arguments are constants, so the shell (which Windows
// needs to start npm.cmd) takes nothing from outside.
export function runNpm(repo, args) {
  const result = spawnSync(`npm ${args.join(" ")}`, {
    cwd: repo,
    shell: true,
    stdio: ["ignore", 2, 2],
    windowsHide: true,
  });
  return { status: result.status ?? 1, error: result.error?.message ?? "" };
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

// Installs the project's dependencies when it is an npm project that has
// none yet, and says what it did. A failed install fails the node with
// npm's error, never a task on a tree that cannot run its checks. So does
// an install that leaves a path git lists: the task's changed-files check
// would take it for the task's own edit.
export function installDependencies({ repo, run = runNpm }) {
  const plan = installPlan(repo);
  if (plan.skip) return { state: "skipped", reason: plan.skip };
  const before = listed(repo);
  const result = run(repo, plan.args);
  const command = `npm ${plan.args[0]}`;
  if (result.status !== 0) {
    const why = result.error || `exit code ${result.status}`;
    throw new Error(`${command} failed (${why}); its output is above`);
  }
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
