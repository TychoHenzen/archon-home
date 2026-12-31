// Archon's worktree cleanups, with the one removal git refuses made safe.
//
// Archon has two cleanups. `archon isolation cleanup --merged` picks the
// worktrees whose branch merged; `archon isolation cleanup --days <days>`, its age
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

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { countOption, flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { CHECK_HISTORY, createGitAnswer, judgeRepeats, readHistory, writeHistory } from "./checks.mjs";
import { failureSentence } from "./failures.mjs";
import { runArchon, runGit } from "./cleanup-git.mjs";
import { readMergedPass, readStalePass } from "./cleanup-passes.mjs";
import { LATE, keepReason, checkWorktree, deinitialize } from "./cleanup-worktree.mjs";
export { gitEnv, GIT_ATTEMPTS, runArchon, runGit, samePath } from "./cleanup-git.mjs";
export { readMergedPass, readStalePass } from "./cleanup-passes.mjs";
export { worktreeList, NO_GIT_ENTRY, LATE, keepReason, checkWorktree, deinitialize } from "./cleanup-worktree.mjs";

// The server sweeps idle worktrees after 14 days (its STALE_THRESHOLD_DAYS
// default), so the age pass matches it rather than the CLI's own 7.
export const STALE_DAYS = 14;

// Archon's two cleanups: each command and the reader for what it prints.
export const PASSES = {
  merged: {
    args: ({ includeClosed }) => [
      "isolation", "cleanup", "--merged", ...(includeClosed ? ["--include-closed"] : []), "--json",
    ],
    read: readMergedPass,
  },
  stale: {
    args: ({ staleDays }) => ["isolation", "cleanup", "--days", String(staleDays), "--json"],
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
  const answer = createGitAnswer(git);
  for (const [name, pass] of Object.entries(PASSES)) {
    try {
      report[name] = sweep(pass, { includeClosed, staleDays }, { archon, git, answer });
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

// Checks one worktree git refused for its submodules, and empties them when
// that loses nothing.
function emptyWorktree(git, worktree, { kept, deinitialized }) {
  const { branch, path } = worktree;
  const reason = keepReason(git, worktree);
  if (reason) {
    kept.push({ branch, path, reason });
    return;
  }
  deinitialize(git, worktree);
  deinitialized.push({ branch, path });
}

// Each worktree git refused for its submodules, emptied or kept, or failed.
function emptyRefused(refused, git) {
  const report = { deinitialized: [], kept: [], failed: [] };
  for (const worktree of refused) {
    try {
      emptyWorktree(git, worktree, report);
    } catch (error) {
      report.failed.push({ branch: worktree.branch, error: error.message });
    }
  }
  return report;
}

// The report when the cleanup could not run a second time. The worktrees
// already emptied stay listed: Archon removes them on its next pass, as
// nothing in them is initialized any more.
function withoutRerun(first, { deinitialized, kept, failed }, answer) {
  const { cleaned, skipped, orphans } = first;
  return { cleaned, deinitialized, kept, skipped, unchecked: answered(answer, first), orphans, failed };
}

// One of Archon's cleanups, with each worktree git refused for its submodules
// checked, deinitialized when that loses nothing, and the cleanup run once
// more so Archon removes it.
export function sweep(pass, options, { archon = runArchon, git = runGit, answer = createGitAnswer(git) } = {}) {
  const args = pass.args(options);
  const first = pass.read(archon(args));
  const emptied = emptyRefused(first.refused, git);
  if (emptied.deinitialized.length === 0) {
    return finish({ first, last: first }, emptied, answer);
  }
  let last;
  try {
    last = pass.read(archon(args));
  } catch (error) {
    emptied.failed.push({ branch: null, error: error.message });
    return withoutRerun(first, emptied, answer);
  }
  return finish({ first, last }, emptied, answer);
}

// Each worktree Archon could not check, with git's answer now to the read
// that failed.
const answered = (answer, pass) => pass.unchecked.map((entry) => ({ ...entry, git: answer(entry.error) }));

const branches = (entries) => new Set(entries.map((entry) => entry.branch));

// The sweep's report from its first pass and its last. A worktree still
// failed at the end is a failure, and so is one still refused after this
// emptied its submodules. One refused on the last pass only was not eligible
// on the first (its run or its pull request ended in between), so nothing here
// checked or emptied it: it is skipped, and the next run takes it.
function finish({ first, last }, { deinitialized, kept, failed }, answer) {
  const settled = new Set([...branches(kept), ...branches(failed)]);
  const emptied = branches(deinitialized);
  const unsettled = (entries) => entries.filter((entry) => !settled.has(entry.branch));
  const refused = unsettled(last.refused);
  const late = refused.filter((entry) => !emptied.has(entry.branch)).map(({ branch }) => ({ branch, reason: LATE }));
  const stillFailed = unsettled(last.failed).map(({ branch, error }) => ({ branch, error }));
  const again = refused
    .filter((entry) => emptied.has(entry.branch))
    .map(({ branch }) => ({ branch, error: "git still refused it after its submodules were emptied" }));
  failed.push(...stillFailed, ...again);
  const cleaned = [...new Set([...first.cleaned, ...(last === first ? [] : last.cleaned)])];
  const skipped = [...last.skipped, ...late];
  return { cleaned, deinitialized, kept, skipped, unchecked: answered(answer, last), orphans: last.orphans, failed };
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
