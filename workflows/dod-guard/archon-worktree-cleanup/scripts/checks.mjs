// A transient cleanup check error keeps the worktree and is retried next run.
// Only the same error for the same branch on that run fails cleanup.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isRemoteTimeout, remoteCheckReader } from "./remote-check.mjs";

// Only merge, worktree-list, direct local-ref and exact remote timeout errors are retryable.
const CHECK_ERROR = /^(?:merge check failed: |Command failed: git -C .+? worktree list\b)/u;

const BRANCH_CHECK = new RegExp(
  "^Failed to verify local branch '([^']+)' at (.+?): Command failed: " +
    "git -C \\2 show-ref --verify --quiet refs\\/heads\\/\\1(?:\\r?\\n|$)",
  "u",
);

export const isCheckError = (error) => CHECK_ERROR.test(error) || BRANCH_CHECK.test(error) || isRemoteTimeout(error);

// Repeat only named reads; show-ref drops --quiet so git reports what it found.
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
function readAnswer(git, read, match) {
  const args = ["-C", match[1], ...read.args(match)];
  try {
    const result = git(undefined, args);
    if (result.status === 0) return read.passed(match);
    return `git ${args.join(" ")} exited with code ${result.status}: ${result.stderr.trim() || "it printed nothing"}`;
  } catch (failure) {
    return failure.message;
  }
}

export function gitAnswer(git, error) {
  for (const read of READS) {
    const match = read.pattern.exec(error);
    if (match) return readAnswer(git, read, match);
  }
  return NO_READ;
}
export const createGitAnswer = (git) => remoteCheckReader(git, (error) => gitAnswer(git, error));

// Every run on this machine reads and writes the same file, because every run
// checks every registered project's worktrees.
export const CHECK_HISTORY = join(homedir(), ".archon", "worktree-cleanup", "check-errors.json");

export const REPEATED = "the previous worktree-cleanup run reported the same error for this branch";

const key = ({ branch, error }) => JSON.stringify([branch, error]);

// Missing or invalid history counts as empty so a bad file cannot fail later runs.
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

// Move repeated unchecked errors to failed; return this run's errors for history.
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
