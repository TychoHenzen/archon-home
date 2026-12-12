// What a queue does with the half-done edits of a stage that stopped (#88).
// They never reach the issue's branch, where the next run, the step plans and
// the pull request all take them for finished work: a rerun then found its
// own step plan already half carried out and reported a plan defect, which
// sent a correct plan back to refinement (CardCleaner #538). The edits go to
// a pushed `kept/<issue>-<commit>` branch instead (publish.mjs keptName), and
// the checkout is left clean, so the next stage redoes the cut-off task from
// the start of its step plan.
//
// Before #88 the queue committed the edits on the issue's branch. A branch
// that still ends in such a commit has it undone by a new commit on top, once
// the work is on a kept/ branch, because nothing force-pushes an issue branch
// (undoKept). The build starts and the plans node of pbi-step call it.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { keptName, publishBranch, publishNote } from "./publish.mjs";
import { git, pushTo } from "./refs.mjs";

export const keptSubject = (issue, owner) => `Keep the unfinished work on #${issue} after ${owner} stopped`;

// How many commits undoKept reads down from the branch's tip.
const LOOKBACK = 50;

// The commit that holds everything the checkout has changed, built with a
// scratch copy of the index, so neither the branch, the index nor the files
// move. `git add -A` takes in untracked files, deletions and a merge
// conflict's markers as they are, the way `git commit -a` would.
function snapshot(repo, { issue, owner }) {
  const real = resolve(repo, git(repo, ["rev-parse", "--git-path", "index"]));
  const scratch = resolve(repo, git(repo, ["rev-parse", "--git-path", "kept-index"]));
  const env = { GIT_INDEX_FILE: scratch };
  try {
    if (existsSync(real)) {
      copyFileSync(real, scratch);
    }
    git(repo, ["add", "-A"], env);
    const tree = git(repo, ["write-tree"], env);
    return git(repo, ["commit-tree", tree, "-p", "HEAD", "-m", keptSubject(issue, owner)]);
  } finally {
    rmSync(scratch, { force: true });
  }
}

// Puts the checkout's edits on a new pushed kept/ branch, then makes the
// checkout match HEAD again. Returns `{ sha, branch }`. The checkout is only
// cleaned once GitHub is read back with the commit, so a push that fails
// leaves every edit where it was, and the commit on a local branch.
export function keepLeftovers(repo, { issue, owner }) {
  const sha = snapshot(repo, { issue, owner });
  const branch = keptName(issue, sha);
  git(repo, ["update-ref", `refs/heads/${branch}`, sha]);
  try {
    pushTo(repo, sha, branch);
  } catch (error) {
    const kept = `the edits are still in the checkout, and commit ${sha} holds them on the local branch ${branch}`;
    throw new Error(`${error.message}; ${kept}`, { cause: error });
  }
  // ASSUMPTION: with GitHub holding the commit, this loses nothing. `add -A`
  // took in every change the status shows, and `clean` without -x leaves the
  // ignored files and any nested repository where they are, as before.
  git(repo, ["reset", "-q", "--hard", "HEAD"]);
  git(repo, ["clean", "-fdq"]);
  syncSubmodules(repo);
  git(repo, ["update-ref", "-d", `refs/heads/${branch}`]);
  return { sha, branch };
}

// The commits at the tip of HEAD that an earlier queue run made to keep a
// stopped stage's edits, newest first. Only a run of them at the very tip
// counts. A kept commit with finished work above it was built on by a rerun,
// so undoing it would undo that work too.
// ASSUMPTION: the subject keptSubject writes is the only mark of such a commit,
// because the commits from before #88 carry no trailer, and no one else writes
// that subject for this issue.
function keptAtTip(repo, issue) {
  const kept = new RegExp(`^Keep the unfinished work on #${issue} after .+ stopped$`, "u");
  const log = git(repo, ["log", "--first-parent", "-n", String(LOOKBACK), "--format=%H%x09%s", "HEAD"]);
  const tip = [];
  for (const line of log.split(/\r?\n/u).filter(Boolean)) {
    const [sha, subject] = line.split("\t");
    if (!kept.test(subject)) {
      break;
    }
    tip.push(sha);
  }
  return tip;
}

// Returns `{ undone, kept, note }`: the newest kept commit that was undone and
// the kept/ branch that now holds it, both "" when the branch's tip is no
// kept commit, and a sentence for the run's log.
// The undo is one new commit that gives the branch the tree it had before the
// first kept commit, so a step plan's `git diff --quiet <base> HEAD -- <file>`
// holds again and the half-done edits stay in the branch's history. It goes to
// GitHub as a fast-forward.
export function undoKept(repo, { branch, issue }) {
  const none = { undone: "", kept: "", note: "" };
  const current = git(repo, ["branch", "--show-current"]);
  if (current !== branch) {
    const where = current || "a detached HEAD";
    return { ...none, note: `No kept commit was looked for, because the checkout is on ${where}, not ${branch}.` };
  }
  const tip = keptAtTip(repo, issue);
  if (tip.length === 0) {
    return none;
  }
  const [newest] = tip;
  const keptBranch = keptName(issue, newest);
  pushTo(repo, newest, keptBranch);
  const before = git(repo, ["rev-parse", `${tip.at(-1)}~1^{tree}`]);
  const message = `Undo the unfinished work kept on #${issue}, which stays on ${keptBranch}`;
  const undo = git(repo, ["commit-tree", before, "-p", "HEAD", "-m", message]);
  git(repo, ["merge", "-q", "--ff-only", undo]);
  syncSubmodules(repo);
  const sent = publishNote(publishBranch(repo, { branch, issue }));
  const some = `${tip.length} kept commit${tip.length === 1 ? "" : "s"}`;
  const said = `The unfinished work an earlier stop kept on ${branch} (${some}, the newest ${newest}) is undone there and stays on ${keptBranch}.`;
  return { undone: newest, kept: keptBranch, note: [said, sent].filter(Boolean).join(" ") };
}

function issueOf(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${value}`);
  }
  return number;
}

runCli({
  url: import.meta.url,
  name: "kept.mjs",
  required: ["branch", "issue", "repo"],
  commands: {
    undo: ({ branch, issue, repo }) => JSON.stringify(undoKept(repo, { branch, issue: issueOf(issue) })),
  },
});
