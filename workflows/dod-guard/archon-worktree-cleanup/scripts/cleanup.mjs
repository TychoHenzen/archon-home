// Archon's merged-worktree cleanup, with the one removal git refuses made safe.
//
// `archon isolation cleanup --merged` picks the worktrees whose branch merged
// and that no run can still claim, then runs a plain `git worktree remove` on
// each. Git refuses a worktree with initialized submodules unless forced, and
// Archon initializes submodules in every worktree it creates, so in a project
// with submodules every merged worktree stays and the run fails each time.
//
// This runs Archon's cleanup, takes the worktrees it could not remove for that
// reason alone, and checks that removing each loses nothing: the worktree and
// every submodule clean, every submodule commit on a remote, no submodule
// stash. It then leaves those submodules uninitialized, as git leaves one that
// was never checked out, and runs Archon's cleanup again, so Archon removes
// the worktree, its branch and its own record of them as it always does.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";

const FAILED = /^\s*Failed: (\S+) (?:\(|\u2014 )(.*)$/u;
const SUBMODULES =
  /^Command failed: git -C (.+?) worktree remove (.+)\nfatal: working trees containing submodules cannot be moved or removed/u;
const SUMMARY = /Merged cleanup complete: (\d+) cleaned, (\d+) skipped, (\d+) failed/u;
const CLEANED = /^\s*Cleaned: (\S+)\s*$/u;
const SKIPPED = /^\s*Skipped: (\S+) \((.*)\)\s*$/u;
const GITLINK = /^160000 [0-9a-f]+ \d+\t(.+)$/u;

// Git for Windows cannot delete a path longer than 260 characters unless
// core.longpaths is on, and a Godot shader cache inside a worktree goes past
// that. Git drops a worktree's registration even when deleting its folder
// fails, and Archon never removes a folder git no longer knows. So every git
// this script runs, and every git the archon it starts runs, gets
// core.longpaths through the environment, appended after any config entries
// already there. No saved config changes.
export function gitEnv(base = process.env) {
  const count = Number.parseInt(base.GIT_CONFIG_COUNT ?? "0", 10);
  const next = Number.isInteger(count) && count >= 0 ? count : 0;
  return {
    ...base,
    GIT_CONFIG_COUNT: String(next + 1),
    [`GIT_CONFIG_KEY_${next}`]: "core.longpaths",
    [`GIT_CONFIG_VALUE_${next}`]: "true",
  };
}

function runProcess(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, env: gitEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) {
    throw new Error(`${command} did not start: ${result.error.message}`);
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

export const runArchon = (args) => runProcess("archon", args);
export const runGit = (cwd, args) => runProcess("git", args, cwd);

function gitOut(git, cwd, args) {
  const result = git(cwd, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

const lines = (text) => text.split(/\r?\n/u).filter((line) => line.trim() !== "");

// Windows paths compare without case and with either slash.
export function samePath(a, b) {
  const norm = (p) => resolve(p).replaceAll("\\", "/").replace(/\/+$/u, "");
  return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

function inside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

// One pass of Archon's cleanup, read from what it prints. Each removal it could
// not make is one "Failed:" line on stderr, its error running on until the
// next. A count that disagrees with Archon's own summary means the format
// changed, so nothing is trusted and the run stops.
export function readPass({ status, stdout, stderr }) {
  const failures = [];
  let current = null;
  for (const line of stderr.split(/\r?\n/u)) {
    const start = FAILED.exec(line);
    if (start) {
      current = { branch: start[1], error: start[2] };
      failures.push(current);
    } else if (current && line.trim() !== "" && !line.trimStart().startsWith("{")) {
      current.error += `\n${line}`;
    } else {
      current = null;
    }
  }
  const summary = SUMMARY.exec(stdout);
  if (!summary) {
    throw new Error(`archon isolation cleanup printed no summary (exit ${status}):\n${stdout}\n${stderr}`.trim());
  }
  const branchFailures = failures.filter((failure) => !/^[0-9a-f]{8}$/u.test(failure.branch));
  if (branchFailures.length !== Number(summary[3])) {
    throw new Error(
      `archon reported ${summary[3]} failed but printed ${branchFailures.length} Failed lines; ` +
        `its output format changed:\n${stderr}`,
    );
  }
  const refused = [];
  const failed = [];
  for (const failure of failures) {
    const match = SUBMODULES.exec(failure.error);
    if (match) {
      refused.push({ branch: failure.branch, repo: match[1].trim(), path: match[2].trim() });
    } else {
      failed.push({ branch: failure.branch, error: failure.error.trim() });
    }
  }
  const cleaned = [];
  const skipped = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const clean = CLEANED.exec(line);
    if (clean) cleaned.push(clean[1]);
    const skip = SKIPPED.exec(line);
    if (skip) skipped.push({ branch: skip[1], reason: skip[2] });
  }
  return { cleaned, skipped, refused, failed };
}

function linkedWorktree(git, repo, path) {
  const entries = [];
  for (const line of lines(gitOut(git, repo, ["worktree", "list", "--porcelain"]))) {
    if (line.startsWith("worktree ")) {
      entries.push({ path: line.slice("worktree ".length), locked: false });
    } else if (line === "locked" || line.startsWith("locked ")) {
      entries.at(-1).locked = true;
    }
  }
  const index = entries.findIndex((entry) => samePath(entry.path, path));
  return index > 0 ? entries[index] : null;
}

function initializedSubmodules(git, dir) {
  return lines(gitOut(git, dir, ["ls-files", "--stage"]))
    .map((line) => GITLINK.exec(line)?.[1])
    .filter((path) => path !== undefined && existsSync(join(dir, path, ".git")));
}

// Why removing this submodule, or one nested in it, would lose work, or null.
function submoduleLoss(git, dir, name) {
  const status = lines(
    gitOut(git, dir, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  );
  if (status.length > 0) {
    return `submodule ${name} has uncommitted changes (${status[0].trim()})`;
  }
  const unpushed = lines(gitOut(git, dir, ["rev-list", "HEAD", "--branches", "--not", "--remotes"]));
  if (unpushed.length > 0) {
    return `submodule ${name} has ${unpushed.length} commit(s) on no remote`;
  }
  if (lines(gitOut(git, dir, ["stash", "list"])).length > 0) {
    return `submodule ${name} has a stash`;
  }
  for (const nested of initializedSubmodules(git, dir)) {
    const loss = submoduleLoss(git, join(dir, nested), `${name}/${nested}`);
    if (loss) return loss;
  }
  return null;
}

// Why this worktree must stay, or null when removing it loses nothing.
export function keepReason(git, { repo, path }) {
  if (!isAbsolute(repo) || !isAbsolute(path) || !existsSync(path)) {
    return `${path} is not a worktree folder on this machine`;
  }
  const entry = linkedWorktree(git, repo, path);
  if (!entry) {
    return `${path} is not a linked worktree of ${repo}`;
  }
  if (entry.locked) {
    return "the worktree is locked";
  }
  const status = lines(
    gitOut(git, path, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  );
  if (status.length > 0) {
    return `uncommitted changes (${status[0].trim()})`;
  }
  for (const name of initializedSubmodules(git, path)) {
    const loss = submoduleLoss(git, join(path, name), name);
    if (loss) return loss;
  }
  return null;
}

// Empties each submodule folder and drops the worktree's private submodule
// clones under <its git dir>/modules, which leaves every submodule as git
// leaves one never initialized. The main checkout's submodules live under the
// common git dir and stay.
export function deinitialize(git, { path }) {
  const gitDir = gitOut(git, path, ["rev-parse", "--absolute-git-dir"]).trim();
  const commonDir = resolve(path, gitOut(git, path, ["rev-parse", "--git-common-dir"]).trim());
  if (!inside(join(commonDir, "worktrees"), gitDir)) {
    throw new Error(`${path} has its git dir at ${gitDir}, outside ${commonDir}/worktrees`);
  }
  for (const name of initializedSubmodules(git, path)) {
    const folder = join(path, name);
    if (!inside(path, folder)) {
      throw new Error(`submodule path ${name} leaves the worktree`);
    }
    for (const child of readdirSync(folder)) {
      rmSync(join(folder, child), { recursive: true, force: true });
    }
  }
  rmSync(join(gitDir, "modules"), { recursive: true, force: true });
  const left = lines(
    gitOut(git, path, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  );
  if (left.length > 0) {
    throw new Error(`${path} is not clean after its submodules were emptied (${left[0].trim()})`);
  }
}

export function cleanup({ includeClosed, archon = runArchon, git = runGit }) {
  const args = ["isolation", "cleanup", "--merged", ...(includeClosed ? ["--include-closed"] : [])];
  const first = readPass(archon(args));
  const kept = [];
  const deinitialized = [];
  const failed = [];
  for (const worktree of first.refused) {
    try {
      const reason = keepReason(git, worktree);
      if (reason) {
        kept.push({ branch: worktree.branch, path: worktree.path, reason });
      } else {
        deinitialize(git, worktree);
        deinitialized.push({ branch: worktree.branch, path: worktree.path });
      }
    } catch (error) {
      failed.push({ branch: worktree.branch, error: error.message });
    }
  }
  const last = deinitialized.length > 0 ? readPass(archon(args)) : first;
  const keptBranches = new Set(kept.map((entry) => entry.branch));
  const failedBranches = new Set(failed.map((entry) => entry.branch));
  for (const entry of [...last.failed, ...last.refused]) {
    if (!keptBranches.has(entry.branch) && !failedBranches.has(entry.branch)) {
      failed.push({ branch: entry.branch, error: entry.error ?? "git still refused it after its submodules were emptied" });
    }
  }
  const cleaned = [...new Set([...first.cleaned, ...(last === first ? [] : last.cleaned)])];
  return { cleaned, deinitialized, kept, skipped: last.skipped, failed };
}

// The workflow's nodes each leave their report in one folder, which the last
// node reads: Archon refuses a reference to a failed node's output.
export const REPORTS = { worktrees: "cleanup.json", runs: "prune.json" };

export function saveReport(dir, name, report) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `${JSON.stringify(report, null, 2)}\n`);
}

// The run's result: each node's report, or null for a node that stopped
// before it wrote one, whose own output says why.
export function readReports(dir) {
  const read = (name) => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), "utf8")) : null);
  return Object.fromEntries(Object.entries(REPORTS).map(([key, name]) => [key, read(name)]));
}

runCli({
  url: import.meta.url,
  name: "cleanup.mjs",
  commands: {
    run: (args) => {
      const report = cleanup({ includeClosed: flagOption(args["include-closed"] ?? "false", "include_closed") });
      if (args.dir) saveReport(args.dir, REPORTS.worktrees, report);
      return { out: JSON.stringify(report, null, 2), code: report.failed.length > 0 ? 1 : 0 };
    },
    report: (args) => {
      if (!args.dir) throw new Error("report needs --dir");
      return JSON.stringify(readReports(args.dir), null, 2);
    },
    // Says whether one worktree could go, and touches nothing.
    check: (args) => {
      if (!args.repo || !args.path) throw new Error("check needs --repo and --path");
      const reason = keepReason(runGit, { repo: args.repo, path: args.path });
      return JSON.stringify({ path: args.path, removable: reason === null, reason });
    },
  },
});
