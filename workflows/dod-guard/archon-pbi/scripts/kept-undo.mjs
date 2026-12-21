// Undoes the commits that a queue run before #88 made to keep a stopped
// stage's edits on the issue's own branch (kept.mjs now sends them to a kept/
// branch). A branch that still ends in one has it undone by a new commit on
// top, once the work is on a kept/ branch, because nothing force-pushes an
// issue branch. The build starts and pbi-step's plans node call `undo`.
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { installAfterMove } from "./deps.mjs";
import { withNote } from "./index-lock.mjs";
import { issueOf } from "./pbi-io.mjs";
import { keptName, publishBranch, publishNote } from "./publish.mjs";
import { git, pushTo } from "./refs.mjs";

// How many commits keptAtTip reads down from the branch's tip.
const LOOKBACK = 50;

// The commits at the tip of HEAD that an earlier queue run made to keep a
// stopped stage's edits, newest first. Only a run of them at the very tip
// counts. A kept commit with finished work above it was built on by a rerun,
// so undoing it would undo that work too.
// ASSUMPTION: the subject keptSubject writes is the only mark of such a
// commit, because the commits from before #88 carry no trailer, and no one
// else writes that subject for this issue.
function keptAtTip(repo, issue) {
  const pattern = `^Keep the unfinished work on #${issue} after .+ stopped$`;
  const kept = new RegExp(pattern, "u");
  const args = ["log", "--first-parent", "-n", String(LOOKBACK)];
  const log = git(repo, [...args, "--format=%H%x09%s", "HEAD"]);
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

// Puts the newest kept commit of `tip` on its kept/ branch, then gives the
// issue's branch the tree it had before the oldest one, in one new commit on
// top, so a step plan's `git diff --quiet <base> HEAD -- <file>` holds again.
// Returns the kept/ branch.
function undoTip(repo, { issue, tip }) {
  const keptBranch = keptName(issue, tip[0]);
  pushTo(repo, tip[0], keptBranch);
  const before = git(repo, ["rev-parse", `${tip.at(-1)}~1^{tree}`]);
  const message =
    `Undo the unfinished work kept on #${issue}, ` +
    `which stays on ${keptBranch}`;
  const undo = git(repo, ["commit-tree", before, "-p", "HEAD", "-m", message]);
  git(repo, ["merge", "-q", "--ff-only", undo]);
  syncSubmodules(repo);
  return keptBranch;
}

// Returns `{ undone, kept, note }`: the newest kept commit that was undone and
// the kept/ branch that now holds it, both "" when the branch's tip is no
// kept commit, and a sentence for the run's log. The half-done edits stay in
// the branch's history, and the undo goes to GitHub as a fast-forward.
export function undoKept(repo, { branch, issue }) {
  const none = { undone: "", kept: "", note: "" };
  const current = git(repo, ["branch", "--show-current"]);
  if (current !== branch) {
    const where = current || "a detached HEAD";
    const note =
      "No kept commit was looked for, because the checkout is on " +
      `${where}, not ${branch}.`;
    return { ...none, note };
  }
  const tip = keptAtTip(repo, issue);
  if (tip.length === 0) {
    return none;
  }
  const kept = undoTip(repo, { issue, tip });
  const sent = publishNote(publishBranch(repo, { branch, issue }));
  const some = `${tip.length} kept commit${tip.length === 1 ? "" : "s"}`;
  const said =
    `The unfinished work an earlier stop kept on ${branch} (${some}, ` +
    `the newest ${tip[0]}) is undone there and stays on ${kept}.`;
  const note = [said, sent].filter(Boolean).join(" ");
  // Named first: an install that stops the undo must not lose the kept/ branch.
  const installed = withNote(note, () => installAfterMove({ repo }));
  return { undone: tip[0], kept, note: [note, installed].filter(Boolean).join(" ") };
}

runCli({
  url: import.meta.url,
  name: "kept-undo.mjs",
  required: ["branch", "issue", "repo"],
  commands: {
    undo: ({ branch, issue, repo }) =>
      JSON.stringify(undoKept(repo, { branch, issue: issueOf(issue) })),
  },
});
