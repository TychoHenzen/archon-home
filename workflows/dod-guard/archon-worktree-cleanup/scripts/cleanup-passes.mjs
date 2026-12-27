// Reads what Archon's two cleanups print: what each removed or skipped, and
// each removal it could not make, sorted by why.

import { isCheckError } from "./checks.mjs";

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

// Which of the five kinds a removal Archon could not make is, and its entry.
function kindOf({ branch, error }) {
  const match = SUBMODULES.exec(error);
  if (match) {
    return ["refused", { branch, repo: match[1].trim(), path: match[2].trim() }];
  }
  const said = error.trim();
  if (UNCOMMITTED.test(said)) {
    return ["skipped", { branch, reason: "has uncommitted changes" }];
  }
  const orphan = ORPHAN.exec(said);
  if (orphan) {
    const reason = "the folder has no .git entry, so it is no worktree any more";
    return ["orphans", { branch, path: orphan[1].trim(), reason }];
  }
  return [isCheckError(said) ? "unchecked" : "failed", { branch, error: said }];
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
  const sorted = { refused: [], skipped: [], orphans: [], unchecked: [], failed: [] };
  for (const failure of failures) {
    const [kind, entry] = kindOf(failure);
    sorted[kind].push(entry);
  }
  return sorted;
}

// Collects stderr entries that start on a line `start` matches; an error's
// further lines run on until a blank line, a JSON log line or the start of
// any entry, this kind or another.
const ENTRY_START = /^\s*(?:Status: Failed - |Failed: |Error processing codebase: )/u;

const continues = (line) => line.trim() !== "" && !line.trimStart().startsWith("{") && !ENTRY_START.test(line);

function readEntries(stderr, start) {
  const entries = [];
  let current = null;
  for (const line of stderr.split(/\r?\n/u)) {
    const match = start(line);
    if (match) {
      current = match;
      entries.push(current);
    } else if (current && continues(line)) {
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

function summaryOf(pattern, output) {
  const summary = pattern.exec(output.stdout);
  if (!summary) throw noSummary(output);
  return summary;
}

// A pass's report from what it cleaned and skipped, its removals Archon could
// not make (`sorted`), and `others`, the failures that have no worktree.
function passReport({ cleaned, skipped }, sorted, others) {
  return {
    cleaned,
    skipped: [...skipped, ...sorted.skipped],
    refused: sorted.refused,
    unchecked: sorted.unchecked,
    orphans: sorted.orphans,
    failed: [...sorted.failed, ...others.map(({ branch, error }) => ({ branch, error: error.trim() }))],
  };
}

// Each removal a merged pass could not make is one "Failed:" line on stderr,
// `Failed: <branch> (<error>)`, so the last ")" closes Archon's own
// parenthesis and is not part of the error.
function mergedFailure(line) {
  const start = FAILED.exec(line);
  return start ? { branch: start[1], error: start[3], wrapped: start[2] === "(" } : null;
}

const unwrapped = ({ branch, error, wrapped }) => ({
  branch,
  error: wrapped ? error.trimEnd().replace(/\)$/u, "") : error,
});

function projectFailure(line) {
  const start = PROJECT_FAILED.exec(line);
  return start ? { branch: null, error: start[1] } : null;
}

function mergedOutcomes(stdout) {
  const cleaned = [];
  const skipped = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const clean = CLEANED.exec(line);
    if (clean) cleaned.push(clean[1]);
    const skip = SKIPPED.exec(line);
    if (skip) skipped.push({ branch: skip[1], reason: skip[2] });
  }
  return { cleaned, skipped };
}

function readJsonPass(output, stale) {
  const { ok, projects, totals } = JSON.parse(output.stdout);
  if (ok !== true || !Array.isArray(projects) || !Number.isInteger(totals?.failed)) throw noSummary(output);
  const outcomes = { cleaned: [], skipped: [] };
  const failures = [];
  const others = [];
  const skip = ({ branchName: branch, reason }) => outcomes.skipped.push({ branch, reason });
  const fail = ({ branchName: branch, error }) => failures.push({ branch, error });
  for (const project of projects) {
    if (stale) {
      for (const env of project.worktrees) {
        if (env.outcome === "cleaned") outcomes.cleaned.push(env.branchName);
        else if (env.outcome === "skipped") skip(env);
        else if (env.outcome === "failed") fail({ ...env, error: env.reason });
        else throw noSummary(output);
      }
      project.unknownPlatform.forEach(skip);
      for (const { id, error } of project.containers.errors) {
        others.push({ branch: `container ${id.slice(0, 8)}`, error });
      }
      if (project.error !== undefined) others.push({ branch: null, error: project.error });
    } else if (project.kind === "swept") {
      outcomes.cleaned.push(...project.result.removed);
      project.result.skipped.forEach(skip);
      project.result.errors.forEach(fail);
    } else if (project.kind === "failed") {
      others.push({ branch: null, error: project.error });
    } else if (project.kind !== "repository-gone" || project.released !== false) {
      throw noSummary(output);
    }
  }
  if (failures.length + others.length !== totals.failed) {
    const returned = failures.length + others.length;
    throw formatChanged(`archon reported ${totals.failed} failed but returned ${returned} errors`, output.stderr);
  }
  return passReport(outcomes, sortFailures(failures), others);
}

// One merged pass, read from what it prints. A project whose whole cleanup
// threw is one `Error processing codebase: <error>` line instead of a "Failed:"
// line, and no branch to name, so it is a failed entry with branch null; the
// worktrees the other projects cleaned and skipped are still reported. A count
// that disagrees with Archon's own summary means the format changed, so
// nothing is trusted and the run stops.
export function readMergedPass(output) {
  if (output.stdout.trimStart().startsWith("{")) return readJsonPass(output, false);
  const summary = summaryOf(MERGED_SUMMARY, output);
  const { stdout, stderr } = output;
  const failures = readEntries(stderr, mergedFailure).map(unwrapped);
  const branchFailures = failures.filter((failure) => !/^[0-9a-f]{8}$/u.test(failure.branch));
  const projects = readEntries(stderr, projectFailure);
  const printed = branchFailures.length + projects.length;
  if (printed !== Number(summary[3])) {
    throw formatChanged(`archon reported ${summary[3]} failed but printed ${printed} failure lines`, stderr);
  }
  return passReport(mergedOutcomes(stdout), sortFailures(failures), projects);
}

const outcomeOf = (state) => (state[1] === "Cleaned" ? { cleaned: true } : { reason: state[2] ?? "" });

function noteBlockLine(blocks, line) {
  const start = CLEANING.exec(line);
  if (start) {
    blocks.push({ branch: start[1], outcome: null });
    return;
  }
  const state = STATUS.exec(line);
  if (state && blocks.at(-1)?.outcome === null) {
    blocks.at(-1).outcome = outcomeOf(state);
  }
}

// The "Cleaning:" blocks above an age pass's summary, sorted by how each ended.
// A block left without a status is a failure, whose status went to stderr.
function staleOutcomes(printed) {
  const blocks = [];
  for (const line of printed.split(/\r?\n/u)) {
    noteBlockLine(blocks, line);
  }
  return {
    unfinished: blocks.filter((block) => block.outcome === null),
    cleaned: blocks.filter((block) => block.outcome?.cleaned).map((block) => block.branch),
    skipped: blocks
      .filter((block) => block.outcome && !block.outcome.cleaned)
      .map((block) => ({ branch: block.branch, reason: block.outcome.reason })),
  };
}

function statusFailure(line) {
  const start = STATUS_FAILED.exec(line);
  return start ? { branch: null, error: start[1] } : null;
}

function containerFailure(line) {
  const start = CONTAINER_FAILED.exec(line);
  return start ? { branch: `container ${start[1]}`, error: start[2] } : null;
}

// Counts that disagree with each other or with Archon's summary mean the
// format changed, and the run stops.
function checkStaleCounts({ summary, outcomes, failures }, stderr) {
  const { cleaned, skipped, unfinished } = outcomes;
  const counts = [cleaned.length, skipped.length, failures.length];
  if (unfinished.length !== failures.length || counts.some((count, i) => count !== Number(summary[i + 1]))) {
    throw formatChanged(
      `archon reported ${summary.slice(1).join("/")} cleaned/skipped/failed but printed ` +
        `${counts.join("/")} with ${unfinished.length} unfinished blocks`,
      stderr,
    );
  }
}

// One age pass. Archon prints a "Cleaning:" block per worktree on stdout,
// ending in its status, except that a failed removal's status goes to stderr,
// in the same order. So the blocks left without a status are the failures, one
// for each "Status: Failed" entry.
export function readStalePass(output) {
  if (output.stdout.trimStart().startsWith("{")) return readJsonPass(output, true);
  const summary = summaryOf(STALE_SUMMARY, output);
  const { stdout, stderr } = output;
  const outcomes = staleOutcomes(stdout.slice(0, summary.index));
  const failures = readEntries(stderr, statusFailure);
  checkStaleCounts({ summary, outcomes, failures }, stderr);
  outcomes.unfinished.forEach((block, i) => {
    failures[i].branch = block.branch;
  });
  return passReport(outcomes, sortFailures(failures), readEntries(stderr, containerFailure));
}
