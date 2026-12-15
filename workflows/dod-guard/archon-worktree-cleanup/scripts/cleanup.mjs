// Archon's worktree cleanups, with the one removal git refuses made safe.
//
// Archon has two cleanups. `archon isolation cleanup --merged` picks the
// worktrees whose branch merged; `archon isolation cleanup <days>`, its age
// sweep, picks the ones idle that long. Both skip a worktree a run can still
// claim, then run a plain `git worktree remove` on each. Git refuses a
// worktree with initialized submodules unless forced twice, and Archon
// initializes submodules in every worktree it creates, so in a project with
// submodules neither cleanup removes anything. The server's own sweep, at
// start and every 6 hours, makes the same plain remove and fails the same
// way; nothing here changes that, it only removes those worktrees after.
//
// This runs each cleanup, takes the worktrees it could not remove for that
// reason alone, and checks that removing each loses nothing: the worktree and
// every submodule clean, every submodule commit on a remote, no submodule
// stash. It then leaves those submodules uninitialized, as git leaves one that
// was never checked out, and runs that cleanup again, so Archon removes the
// worktree, its branch and its own record of them as it always does.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { countOption, flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { CHECK_HISTORY, gitAnswer, isCheckError, judgeRepeats, readHistory, writeHistory } from "./checks.mjs";
import { failureSentence } from "./failures.mjs";
import { branchLoss } from "./unpushed.mjs";

const FAILED = /^\s*Failed: (\S+) (\(|\u2014 )(.*)$/u;
const SUBMODULES =
  /^Command failed: git -C (.+?) worktree remove (.+)\nfatal: working trees containing submodules cannot be moved or removed/u;
const UNCOMMITTED = /^Worktree at .+ has uncommitted changes\.$/u;
// ASSUMPTION: Archon words a folder whose .git entry is gone as "Cannot verify
// worktree ownership at <folder>: ENOENT ... <folder>\.git", as its failed runs
// printed it; no Archon source was at hand to confirm the words between.
// A recorded run (dod-guard, 2026-12-06) repeats the first clause before
// ENOENT, so the clause may occur more than once and the last folder is kept.
const ORPHAN = /^(?:Cannot verify worktree ownership at (.+?): )+ENOENT\b[^\n]*'\1[\\/]\.git'/u;
// Git could not open the global config: Archon was rewriting it at that
// moment (see safedirs.mjs), and git stopped before it did anything.
const CONFIG_BUSY = /\.gitconfig': Permission denied/u;
const MERGED_SUMMARY =/Merged cleanup complete: (\d+) cleaned, (\d+) skipped, (\d+) failed/u;
// A project whose whole merged cleanup threw: Archon prints this one line for
// it on stderr and counts it as one failed, in place of any "Failed:" line.
const PROJECT_FAILED = /^\s*Error processing codebase: (.*)$/u;
const CLEANED = /^\s*Cleaned: (\S+)\s*$/u;
const SKIPPED = /^\s*Skipped: (\S+) \((.*)\)\s*$/u;
const STALE_SUMMARY = /^Cleanup complete: (\d+) cleaned, (\d+) skipped, (\d+) failed/mu;
const CLEANING = /^Cleaning: (.+?)\s*$/u;
const STATUS = /^\s*Status: (Cleaned|Skipped)\b(?: \u2014 (.*))?/u;
const STATUS_FAILED = /^\s*Status: Failed - (.*)$/u;
const CONTAINER_FAILED = /^\s*Failed: ([0-9a-f]{8}) \u2014 (.*)$/u;
const GITLINK = /^160000 [0-9a-f]+ \d+\t(.+)$/u;

// The server sweeps idle worktrees after 14 days (its STALE_THRESHOLD_DAYS
// default), so the age pass matches it rather than the CLI's own 7.
export const STALE_DAYS = 14;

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

export const GIT_ATTEMPTS = 3;
const RETRY_MS = 500;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Runs the command, and again after a pause, up to `attempts` times in all,
// while it fails because the global git config could not be opened.
function runProcess(command, args, cwd, { attempts = 1, spawn = spawnSync, sleep = sleepSync } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const result = spawn(command, args, { cwd, env: gitEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (result.error) {
      throw new Error(`${command} did not start: ${result.error.message}`);
    }
    const done = { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    if (done.status === 0 || attempt >= attempts || !CONFIG_BUSY.test(done.stderr)) return done;
    sleep(RETRY_MS);
  }
}

// Archon runs once: a second cleanup would no longer list what the first
// removed. Every git this script runs only reads, so each can run again, and
// the one write that goes through runGit, in safedirs.mjs, already repeats.
export const runArchon = (args) => runProcess("archon", args);
export const runGit = (cwd, args, options) => runProcess("git", args, cwd, { attempts: GIT_ATTEMPTS, ...options });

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

// Each removal Archon could not make, sorted five ways: git's refusal for
// submodules, which this can make safe; Archon's own refusal of a worktree
// with uncommitted changes, a skip like any other; a folder with no .git
// entry, which is what a removal that stopped halfway leaves and no worktree
// any more, so an orphan to report; a check that failed before Archon tried
// the removal, so a worktree not checked (checks.mjs); and the rest,
// failures. An orphan folder stays on disk: its files may be work no commit
// holds, and with no .git nothing here can tell.
function sortFailures(failures) {
  const refused = [];
  const skipped = [];
  const orphans = [];
  const unchecked = [];
  const failed = [];
  for (const { branch, error } of failures) {
    const match = SUBMODULES.exec(error);
    const orphan = ORPHAN.exec(error.trim());
    if (match) {
      refused.push({ branch, repo: match[1].trim(), path: match[2].trim() });
    } else if (UNCOMMITTED.test(error.trim())) {
      skipped.push({ branch, reason: "has uncommitted changes" });
    } else if (orphan) {
      orphans.push({ branch, path: orphan[1].trim(), reason: "the folder has no .git entry, so it is no worktree any more" });
    } else if (isCheckError(error.trim())) {
      unchecked.push({ branch, error: error.trim() });
    } else {
      failed.push({ branch, error: error.trim() });
    }
  }
  return { refused, skipped, orphans, unchecked, failed };
}

// Collects stderr entries that start on a line `start` matches; an error's
// further lines run on until a blank line, a JSON log line or the start of
// any entry, this kind or another.
const ENTRY_START = /^\s*(?:Status: Failed - |Failed: |Error processing codebase: )/u;

function readEntries(stderr, start) {
  const entries = [];
  let current = null;
  for (const line of stderr.split(/\r?\n/u)) {
    const match = start(line);
    if (match) {
      current = match;
      entries.push(current);
    } else if (current && line.trim() !== "" && !line.trimStart().startsWith("{") && !ENTRY_START.test(line)) {
      current.error += `\n${line}`;
    } else {
      current = null;
    }
  }
  return entries;
}

const noSummary = ({ status, stdout, stderr }) =>
  new Error(`archon isolation cleanup printed no summary (exit ${status}):\n${stdout}\n${stderr}`.trim());

const formatChanged = (detail, stderr) => new Error(`${detail}; its output format changed:\n${stderr}`);

// One merged pass, read from what it prints. Each removal it could not make is
// one "Failed:" line on stderr, `Failed: <branch> (<error>)`, so the last ")"
// closes Archon's own parenthesis and is not part of the error. A project
// whose whole cleanup threw is one `Error processing codebase: <error>` line
// instead, and no branch to name, so it is a failed entry with branch null; the
// worktrees the other projects cleaned and skipped are still reported. A count
// that disagrees with Archon's own summary means the format changed, so
// nothing is trusted and the run stops.
export function readMergedPass({ status, stdout, stderr }) {
  const summary = MERGED_SUMMARY.exec(stdout);
  if (!summary) throw noSummary({ status, stdout, stderr });
  const failures = readEntries(stderr, (line) => {
    const start = FAILED.exec(line);
    return start ? { branch: start[1], error: start[3], wrapped: start[2] === "(" } : null;
  }).map(({ branch, error, wrapped }) => ({
    branch,
    error: wrapped ? error.trimEnd().replace(/\)$/u, "") : error,
  }));
  const branchFailures = failures.filter((failure) => !/^[0-9a-f]{8}$/u.test(failure.branch));
  const projects = readEntries(stderr, (line) => {
    const start = PROJECT_FAILED.exec(line);
    return start ? { error: start[1] } : null;
  });
  const printed = branchFailures.length + projects.length;
  if (printed !== Number(summary[3])) {
    throw formatChanged(`archon reported ${summary[3]} failed but printed ${printed} failure lines`, stderr);
  }
  const sorted = sortFailures(failures);
  const cleaned = [];
  const skipped = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const clean = CLEANED.exec(line);
    if (clean) cleaned.push(clean[1]);
    const skip = SKIPPED.exec(line);
    if (skip) skipped.push({ branch: skip[1], reason: skip[2] });
  }
  return {
    cleaned,
    skipped: [...skipped, ...sorted.skipped],
    refused: sorted.refused,
    unchecked: sorted.unchecked,
    orphans: sorted.orphans,
    failed: [...sorted.failed, ...projects.map(({ error }) => ({ branch: null, error: error.trim() }))],
  };
}

// One age pass. Archon prints a "Cleaning:" block per worktree on stdout,
// ending in its status, except that a failed removal's status goes to stderr,
// in the same order. So the blocks left without a status are the failures, one
// for each "Status: Failed" entry. Counts that disagree with each other or
// with Archon's summary mean the format changed, and the run stops.
export function readStalePass({ status, stdout, stderr }) {
  const summary = STALE_SUMMARY.exec(stdout);
  if (!summary) throw noSummary({ status, stdout, stderr });
  const blocks = [];
  for (const line of stdout.slice(0, summary.index).split(/\r?\n/u)) {
    const start = CLEANING.exec(line);
    const state = STATUS.exec(line);
    if (start) {
      blocks.push({ branch: start[1], outcome: null });
    } else if (state && blocks.length > 0 && blocks.at(-1).outcome === null) {
      blocks.at(-1).outcome = state[1] === "Cleaned" ? { cleaned: true } : { reason: state[2] ?? "" };
    }
  }
  const failures = readEntries(stderr, (line) => {
    const start = STATUS_FAILED.exec(line);
    return start ? { branch: null, error: start[1] } : null;
  });
  const unfinished = blocks.filter((block) => block.outcome === null);
  const cleaned = blocks.filter((block) => block.outcome?.cleaned).map((block) => block.branch);
  const skipped = blocks
    .filter((block) => block.outcome && !block.outcome.cleaned)
    .map((block) => ({ branch: block.branch, reason: block.outcome.reason }));
  const counts = [cleaned.length, skipped.length, failures.length];
  if (unfinished.length !== failures.length || counts.some((count, i) => count !== Number(summary[i + 1]))) {
    throw formatChanged(
      `archon reported ${summary.slice(1).join("/")} cleaned/skipped/failed but printed ` +
        `${counts.join("/")} with ${unfinished.length} unfinished blocks`,
      stderr,
    );
  }
  unfinished.forEach((block, i) => {
    failures[i].branch = block.branch;
  });
  const sorted = sortFailures(failures);
  const containers = readEntries(stderr, (line) => {
    const start = CONTAINER_FAILED.exec(line);
    return start ? { branch: `container ${start[1]}`, error: start[2] } : null;
  });
  return {
    cleaned,
    skipped: [...skipped, ...sorted.skipped],
    refused: sorted.refused,
    unchecked: sorted.unchecked,
    orphans: sorted.orphans,
    failed: [...sorted.failed, ...containers.map(({ branch, error }) => ({ branch, error: error.trim() }))],
  };
}

// Every worktree of the repository at `repo`, its main checkout first: the
// path, the branch it has out (null when detached) and why it is locked (null
// when it is not, "" for a lock with no reason).
export function worktreeList(git, repo) {
  const entries = [];
  for (const line of lines(gitOut(git, repo, ["worktree", "list", "--porcelain"]))) {
    if (line.startsWith("worktree ")) {
      entries.push({ path: line.slice("worktree ".length), branch: null, lockReason: null });
    } else if (line.startsWith("branch ")) {
      entries.at(-1).branch = line.slice("branch ".length).replace(/^refs\/heads\//u, "");
    } else if (line === "locked" || line.startsWith("locked ")) {
      entries.at(-1).lockReason = line.slice("locked".length).trim();
    }
  }
  return entries;
}

function linkedWorktree(git, repo, path) {
  const entries = worktreeList(git, repo);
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
  // A submodule whose clone never finished has no HEAD yet. It has no checked
  // out commit to be missing from a remote, but a branch of its own could.
  const born = git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"]).status === 0;
  const unpushed = lines(gitOut(git, dir, ["rev-list", ...(born ? ["HEAD"] : []), "--branches", "--not", "--remotes"]));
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

export const NO_GIT_ENTRY = "the folder has no .git entry, so git cannot check its files";

// Why a worktree git first refused on the second pass is left for the next run.
export const LATE = "it became removable during this run, so the next run empties its submodules";

// Why this worktree must stay, or null when removing it loses nothing. A
// locked worktree stays, unless `lockAllowed` accepts the reason it is locked
// for (launchfailed-settle.mjs allows the lock Archon puts on while it builds).
export function keepReason(git, { repo, path }, { lockAllowed = () => false } = {}) {
  if (!isAbsolute(repo) || !isAbsolute(path) || !existsSync(path)) {
    return `${path} is not a worktree folder on this machine`;
  }
  const entry = linkedWorktree(git, repo, path);
  if (!entry) {
    return `${path} is not a linked worktree of ${repo}`;
  }
  // Without its .git entry the folder is no worktree, and git would answer
  // every check below for whichever repository encloses it (~/.archon is one).
  if (!existsSync(join(path, ".git"))) {
    return NO_GIT_ENTRY;
  }
  if (entry.lockReason !== null && !lockAllowed(entry.lockReason)) {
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

// The check command's answer for one worktree. A sweep only meets worktrees
// whose branch merged, so keepReason leaves the branch's own commits alone,
// but an operator who reads `removable: true` may delete the worktree by hand.
// So this also keeps a worktree whose branch holds a commit no remote has, and
// names the commits (unpushed.mjs).
export function checkWorktree(git, { repo, path }) {
  const reason = keepReason(git, { repo, path }) ?? branchLoss(git, path);
  return { path, removable: reason === null, reason };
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

// Archon's two cleanups: each command and the reader for what it prints.
export const PASSES = {
  merged: {
    args: ({ includeClosed }) => ["isolation", "cleanup", "--merged", ...(includeClosed ? ["--include-closed"] : [])],
    read: readMergedPass,
  },
  stale: {
    args: ({ staleDays }) => ["isolation", "cleanup", String(staleDays)],
    read: readStalePass,
  },
};

const emptyReport = () => ({
  cleaned: [],
  deinitialized: [],
  kept: [],
  skipped: [],
  unchecked: [],
  orphans: [],
  failed: [],
});

// Each pass runs even when the other could not, and a pass that stops reports
// why under its own failed. With a history file, a check error the previous
// run saved for the same branch fails this run, and this run saves its own
// check errors there for the next (checks.mjs). A save that fails fails the
// run too, since the next run would judge repeats against an older file, but
// the report of what both passes did is still returned.
export function cleanup({ includeClosed, staleDays = STALE_DAYS, archon = runArchon, git = runGit, history = null }) {
  const report = {};
  for (const [name, pass] of Object.entries(PASSES)) {
    try {
      report[name] = sweep(pass, { includeClosed, staleDays }, { archon, git });
    } catch (error) {
      report[name] = { ...emptyReport(), failed: [{ branch: null, error: error.message }] };
    }
  }
  if (!history) return report;
  const judged = judgeRepeats(report, readHistory(history));
  try {
    writeHistory(history, judged.seen);
  } catch (error) {
    // ASSUMPTION: the merged part carries the failure, so the report keeps
    // one part per cleanup; the history file serves both passes alike.
    judged.report.merged.failed.push({
      branch: null,
      error: `could not save this run's check errors to ${history} for the next run: ${error.message}`,
    });
  }
  return judged.report;
}

// One of Archon's cleanups, with each worktree git refused for its submodules
// checked, deinitialized when that loses nothing, and the cleanup run once
// more so Archon removes it.
export function sweep(pass, options, { archon = runArchon, git = runGit } = {}) {
  const args = pass.args(options);
  const first = pass.read(archon(args));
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
  if (deinitialized.length === 0) {
    return finish(first, first, { deinitialized, kept, failed }, git);
  }
  let last;
  try {
    last = pass.read(archon(args));
  } catch (error) {
    // The worktrees already emptied stay listed: Archon removes them on its
    // next pass, as nothing in them is initialized any more.
    failed.push({ branch: null, error: error.message });
    const { cleaned, skipped, orphans } = first;
    return { cleaned, deinitialized, kept, skipped, unchecked: answered(git, first), orphans, failed };
  }
  return finish(first, last, { deinitialized, kept, failed }, git);
}

// Each worktree Archon could not check, with git's answer now to the read
// that failed.
const answered = (git, pass) => pass.unchecked.map((entry) => ({ ...entry, git: gitAnswer(git, entry.error) }));

// The sweep's report from its first pass and its last. A worktree still
// failed at the end is a failure, and so is one still refused after this
// emptied its submodules. One refused on the last pass only was not eligible
// on the first (its run or its pull request ended in between), so nothing here
// checked or emptied it: it is skipped, and the next run takes it.
function finish(first, last, { deinitialized, kept, failed }, git) {
  const keptBranches = new Set(kept.map((entry) => entry.branch));
  const failedBranches = new Set(failed.map((entry) => entry.branch));
  const emptied = new Set(deinitialized.map((entry) => entry.branch));
  const settled = (entry) => keptBranches.has(entry.branch) || failedBranches.has(entry.branch);
  const late = [];
  for (const entry of last.failed.filter((item) => !settled(item))) {
    failed.push({ branch: entry.branch, error: entry.error });
  }
  for (const entry of last.refused.filter((item) => !settled(item))) {
    if (emptied.has(entry.branch)) {
      failed.push({ branch: entry.branch, error: "git still refused it after its submodules were emptied" });
    } else {
      late.push({ branch: entry.branch, reason: LATE });
    }
  }
  const cleaned = [...new Set([...first.cleaned, ...(last === first ? [] : last.cleaned)])];
  const skipped = [...last.skipped, ...late];
  return { cleaned, deinitialized, kept, skipped, unchecked: answered(git, last), orphans: last.orphans, failed };
}

// The run fails for a failed entry in either pass and for nothing else: a
// worktree kept, skipped or not checked, or an orphan folder, is reported and
// passes. A check error the previous run also reported is a failed entry.
export const exitCode = (report) => (Object.values(report).some((pass) => pass.failed.length > 0) ? 1 : 0);

// The workflow's nodes each leave their report in one folder, which the last
// node reads: Archon refuses a reference to a failed node's output.
export const REPORTS = {
  worktrees: "cleanup.json",
  launchFailed: "launch-failed.json",
  runs: "prune.json",
  safeDirectories: "safedirs.json",
};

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
      const report = cleanup({
        includeClosed: flagOption(args["include-closed"] ?? "false", "include_closed"),
        staleDays: countOption(args["stale-days"] ?? String(STALE_DAYS), "stale-days"),
        history: CHECK_HISTORY,
      });
      if (args.dir) saveReport(args.dir, REPORTS.worktrees, report);
      const failed = Object.values(report).flatMap((pass) => pass.failed);
      const err = failureSentence(failed, ["worktree", "worktrees"]);
      return { out: JSON.stringify(report, null, 2), code: exitCode(report), err };
    },
    report: (args) => {
      if (!args.dir) throw new Error("report needs --dir");
      return JSON.stringify(readReports(args.dir), null, 2);
    },
    // Says whether one worktree could go, and touches nothing.
    check: (args) => {
      if (!args.repo || !args.path) throw new Error("check needs --repo and --path");
      return JSON.stringify(checkWorktree(runGit, { repo: args.repo, path: args.path }));
    },
  },
});
