// pbi-step's checkout node: the switch to a pull request's branch, from a
// clean checkout, with the branch's local-only commits on GitHub first
// (publish.mjs). A local branch behind GitHub's copy fast-forwards, and one
// that holds commits GitHub could not take, because both moved or because a
// red test sits on it, is moved to GitHub's copy once those commits are on a
// kept/ branch. So a stage always starts from GitHub's commit, and the switch
// no longer fails with "<branch> is not at origin/<branch>" (#111). A run that
// Archon resumed after its process died has the edits of its own unfinished
// step in the checkout, and those go to a kept/ branch first (#206). A branch
// that another live run of the same issue has checked out is not switched to:
// this run steps aside and ends without failing, which counts no stop on the
// issue (#267).
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { recordAside } from "./aside.mjs";
import { changedPaths } from "./checkout.mjs";
import { installAfterMove } from "./deps.mjs";
import { clearLeftoverLock, withNote } from "./index-lock.mjs";
import { beginStep, keepUnsettled, unsettledNote, withSaveNote } from "./open-step.mjs";
import { liveHolder } from "./live-holder.mjs";
import { issueOf } from "./pbi-io.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import { commitOf, fetchBranch, git, tracking } from "./refs.mjs";

// Puts the local `branch` level with GitHub's copy of it, which is already
// fetched and holds everything the local branch's commits can go to.
function levelWithGitHub(repo, branch, { sha, kept }) {
  const remote = `origin/${branch}`;
  if (!sha) {
    return git(repo, ["switch", "-q", "--track", remote]);
  }
  if (kept) {
    return git(repo, ["switch", "-q", "-C", branch, remote]);
  }
  git(repo, ["switch", "-q", branch]);
  return git(repo, ["merge", "-q", "--ff-only", remote]);
}

// The paths a refusal names. Archon shows a failed node's last 2,000
// characters of stderr as its error, which is what the queue's hold reads, so
// the refusal is one sentence that stays whole: a list of sixty paths printed
// after it was cut in the middle of a file name (#206).
const NAMED_PATHS = 5;

export function refusal(branch, paths) {
  const count = paths.length;
  const held = `${count} changed file${count === 1 ? "" : "s"}`;
  const more = count > NAMED_PATHS ? ` and ${count - NAMED_PATHS} more` : "";
  const named = `${paths.slice(0, NAMED_PATHS).join(", ")}${more}`;
  const left = `no step of this run left ${count === 1 ? "it" : "them"}`;
  const why = `${left}, so the switch was refused and every file stays as it was`;
  return `The checkout held ${held} before the switch to ${branch}, and ${why}: ${named}.`;
}

// An empty leftover index.lock goes first (index-lock.mjs), and any later
// error names the removed file. The first submodule update puts back a
// submodule an earlier root's branch left behind, which would otherwise fail
// the clean check. The last one checks out each submodule at the commit the
// branch records. What an unfinished step of this run left in the checkout is
// saved on a kept/ branch first (open-step.mjs), and any other path in it
// refuses the switch. The step this switch begins is recorded once it is done.
// Before any of that, a branch that another live run of the issue holds ends
// the checkout as `aside`, the holder's run id, and touches nothing: not this
// checkout, not the holder's worktree. Every other result has `aside` "".
// `deps` are the tests' seams (liveHolder).
export function checkoutBranch(repo, { branch, issue, owner, dir }, deps = {}) {
  const holder = liveHolder({ repo, branch, issue }, deps);
  if (holder) {
    const note = recordAside(dir, { issue, branch, ...holder });
    return { aside: holder.run, note };
  }
  const lock = clearLeftoverLock(repo);
  return withNote(lock, () => {
    syncSubmodules(repo);
    const interrupted = keepUnsettled(repo, { dir, issue });
    const dirty = changedPaths(repo);
    if (dirty.length > 0) {
      throw new Error(refusal(branch, dirty));
    }
    try {
      return switchTo(repo, { branch, issue, owner, dir, interrupted, lock });
    } catch (error) {
      throw withSaveNote(error, interrupted);
    }
  });
}

function switchTo(repo, { branch, issue, owner, dir, interrupted, lock }) {
  fetchBranch(repo, branch);
  const published = publishBranch(repo, { branch, issue });
  levelWithGitHub(repo, branch, published);
  syncSubmodules(repo);
  const head = git(repo, ["rev-parse", "HEAD"]);
  if (head !== commitOf(repo, tracking(branch))) {
    throw new Error(`${branch} is not at origin/${branch}`);
  }
  // Named first: an install that stops the switch must not lose the kept/ branch.
  const sent = publishNote(published, head);
  const installed = withNote(sent, () => installAfterMove({ repo }));
  beginStep(dir, { issue, owner, branch });
  const note = [lock, interrupted && unsettledNote(interrupted), sent, installed];
  return { ...published, head, interrupted, aside: "", note: note.filter(Boolean).join(" ") };
}

runCli({
  url: import.meta.url,
  name: "branch.mjs",
  required: ["branch", "dir", "issue", "owner", "repo"],
  commands: {
    checkout: ({ branch, dir, issue, owner, repo }) =>
      JSON.stringify(checkoutBranch(repo, { branch, issue: issueOf(issue), owner, dir })),
  },
});
