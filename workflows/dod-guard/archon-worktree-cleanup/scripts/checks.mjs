// The worktrees Archon could not check, and how a run tells a check error that
// clears by itself from one that does not.
//
// Archon's merged cleanup checks every registered project's worktrees, and a
// check can fail for a moment: git timed out, or GitHub did not answer. Such a
// worktree is not removed, so nothing is lost, and the next run checks it
// again. So a check error does not fail the run the first time. The run lists
// the worktree under unchecked with Archon's error and git's own answer to the
// read that failed, and it saves the error for the next run, whichever
// project's timer starts that one. Only the same error for the same branch on
// that next run fails it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// An error Archon prints for a worktree before it tries to remove it: its
// merge check failed, or it could not list a project's worktrees. The age
// pass can also report the exact branch-ref verification read directly,
// without the merge-check prefix. Any other error is a removal failure.
const CHECK_ERROR = /^(?:merge check failed: |Command failed: git -C .+? worktree list\b)/u;

const BRANCH_CHECK =
  /^Failed to verify local branch '([^']+)' at (.+?): Command failed: git -C \2 show-ref --verify --quiet refs\/heads\/\1(?:\r?\n|$)/u;

export const isCheckError = (error) => CHECK_ERROR.test(error) || BRANCH_CHECK.test(error);

// The reads a check error can name that this asks git again. Archon's merge
// check catches git's error and keeps only the command, so git's answer is
// what says why. Both only read. show-ref drops --quiet, so that git says
// what it found.
const READS = [
  {
    pattern: /Command failed: git -C (.+?) show-ref --verify --quiet (refs\/heads\/\S+)/u,
    args: ([, , ref]) => ["show-ref", "--verify", ref],
    passed: ([, repo, ref]) => `the branch exists now: git found ${ref} in ${repo}`,
  },
  {
    pattern: /Command failed: git -C (.+?) worktree list --porcelain\b/u,
    args: () => ["worktree", "list", "--porcelain"],
    passed: ([, repo]) => `git lists the worktrees of ${repo} now`,
  },
];

export const NO_READ = "Archon's error names no git read this run can repeat, so git's own answer is unknown";

// Git's answer now to the read the error names: what git printed, or that the
// read succeeds now.
export function gitAnswer(git, error) {
  for (const read of READS) {
    const match = read.pattern.exec(error);
    if (!match) continue;
    const args = ["-C", match[1], ...read.args(match)];
    try {
      const result = git(undefined, args);
      if (result.status === 0) return read.passed(match);
      return `git ${args.join(" ")} exited with code ${result.status}: ${result.stderr.trim() || "it printed nothing"}`;
    } catch (failure) {
      return failure.message;
    }
  }
  return NO_READ;
}

// Every run on this machine reads and writes the same file, because every run
// checks every registered project's worktrees.
export const CHECK_HISTORY = join(homedir(), ".archon", "worktree-cleanup", "check-errors.json");

export const REPEATED = "the previous worktree-cleanup run reported the same error for this branch";

const key = ({ branch, error }) => JSON.stringify([branch, error]);

// The check errors the previous run saved.
// ASSUMPTION: a file that is missing or cannot be parsed holds none. At worst
// one repeat then counts as a first error, and this run's save replaces the
// file, where failing would fail every later run on the same file.
export function readHistory(path) {
  if (!existsSync(path)) return new Set();
  try {
    return new Set(JSON.parse(readFileSync(path, "utf8")).errors.map(key));
  } catch {
    return new Set();
  }
}

export function writeHistory(path, errors) {
  mkdirSync(dirname(path), { recursive: true });
  const unique = [...new Map(errors.map(({ branch, error }) => [key({ branch, error }), { branch, error }])).values()];
  writeFileSync(path, `${JSON.stringify({ errors: unique }, null, 2)}\n`);
}

// Each pass's unchecked worktrees, with the ones whose error the previous run
// also reported moved to failed with a note. Returns the report and every check
// error this run saw, for the next run.
export function judgeRepeats(report, previous) {
  const seen = [];
  const judged = {};
  for (const [name, pass] of Object.entries(report)) {
    seen.push(...pass.unchecked);
    const repeated = pass.unchecked.filter((entry) => previous.has(key(entry)));
    judged[name] = {
      ...pass,
      unchecked: pass.unchecked.filter((entry) => !previous.has(key(entry))),
      failed: [...pass.failed, ...repeated.map((entry) => ({ ...entry, note: REPEATED }))],
    };
  }
  return { report: judged, seen };
}
