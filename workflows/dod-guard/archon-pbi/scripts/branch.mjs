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
import { execFileSync } from "node:child_process";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { recordAside } from "./aside.mjs";
import { changedPaths } from "./checkout.mjs";
import { preserveForInspection } from "./conflict-checkout.mjs";
import { installAfterMove } from "./deps.mjs";
import { clearLeftoverLock, withNote } from "./index-lock.mjs";
import { beginStep, keepUnsettled, unsettledNote, withSaveNote } from "./open-step.mjs";
import { liveHolder } from "./live-holder.mjs";
import { issueOf } from "./pbi-io.mjs";
import { guardedIdentity } from "./pack-identity.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import { commitOf, fetchBranch, git, tracking } from "./refs.mjs";
import { refusal } from "./switch-refusal.mjs";

export function verifiedReviewTarget(repository, pullRequest, readPull = (repo, number) =>
  JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${number}`], { encoding: "utf8" }))) {
  const pull = readPull(repository, pullRequest);
  if (pull.state !== "open") {
    throw new Error(`pull request #${pullRequest} is not open`);
  }
  if (pull.head?.repo?.full_name?.toLowerCase() !== repository.toLowerCase()) {
    throw new Error(`pull request #${pullRequest} does not have a verifiable same-repository head`);
  }
  if (!pull.head.ref || !/^[0-9a-f]{40}$/iu.test(pull.head.sha ?? "")) {
    throw new Error(`pull request #${pullRequest} does not have a verifiable same-repository head`);
  }
  return { branch: pull.head.ref, head: pull.head.sha };
}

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

// An empty leftover index.lock goes first (index-lock.mjs), and any later
// error names the removed file. The first submodule update puts back a
// submodule an earlier root's branch left behind, which would otherwise fail
// the clean check. The last one checks out each submodule at the commit the
// branch records. What an unfinished step of this run left in the checkout is
// saved on a kept/ branch first (open-step.mjs), and any other path in it
// refuses the switch. The step this switch begins is recorded once it is done.
// First, a branch another live run of the issue holds ends it as `aside`
// (aside.mjs); every other result has `aside` "". `deps` are liveHolder's seams.
export function checkoutBranch(repo, { branch, issue, owner, dir, repository, pullRequest }, deps = {}) {
  let reviewHead = "";
  if (owner === "review-pr") {
    const target = (deps.verifiedReviewTarget ?? verifiedReviewTarget)(repository, pullRequest);
    branch = target.branch;
    reviewHead = target.head;
  }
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
      return switchTo(repo, { branch, issue, owner, dir, interrupted, lock, repository, reviewHead }, deps);
    } catch (error) {
      throw withSaveNote(error, interrupted);
    }
  });
}

function switchTo(repo, { branch, issue, owner, dir, interrupted, lock, repository, reviewHead }, deps) {
  const identity = deps.guardedIdentity ?? guardedIdentity;
  const inspectOnly = owner === "conflict-triage" && identity(repo, { target: branch, repository });
  if (inspectOnly && !branch.startsWith(`codex/${issue}-`)) {
    throw new Error(`Cannot inspect ${branch}: it is not the selected issue #${issue}'s branch`);
  }
  (deps.fetchBranch ?? fetchBranch)(repo, branch);
  if (reviewHead && commitOf(repo, tracking(branch)) !== reviewHead) {
    throw new Error(`pull request head moved before checkout: expected ${reviewHead}, found ${commitOf(repo, tracking(branch)) || "no branch"}`);
  }
  let published;
  if (owner === "review-pr") {
    published = { branch, sha: reviewHead, pushed: 0, kept: "" };
  } else if (inspectOnly) {
    published = preserveForInspection(repo, branch, issue);
  } else {
    published = publishBranch(repo, { branch, issue, repository });
  }
  levelWithGitHub(repo, branch, published);
  syncSubmodules(repo);
  const head = git(repo, ["rev-parse", "HEAD"]);
  if (reviewHead && head !== reviewHead) {
    throw new Error(`pull request head changed before review: expected ${reviewHead}, checked out ${head}`);
  }
  if (head !== commitOf(repo, tracking(branch))) {
    throw new Error(`${branch} is not at origin/${branch}`);
  }
  // Named first: an install that stops the switch must not lose the kept/ branch.
  const sent = published.localOnly
    ? `Local-only commit ${published.sha} is preserved as ${published.kept}; no push made before conflict triage.`
    : publishNote(published, head);
  const installed = withNote(sent, () => installAfterMove({ repo }));
  beginStep(dir, { issue, owner, branch });
  const note = [lock, interrupted && unsettledNote(interrupted), sent, installed];
  const local_candidate = published.localCandidate ?? "";
  return { ...published, head, interrupted, aside: "", local_candidate, note: note.filter(Boolean).join(" ") };
}

runCli({
  url: import.meta.url,
  name: "branch.mjs",
  required: ["branch", "dir", "issue", "owner", "repo"],
  commands: {
    checkout: ({ branch, dir, issue, owner, repo, repository, pull_request }) =>
      JSON.stringify(checkoutBranch(repo, {
        branch, issue: issueOf(issue), owner, dir, repository, pullRequest: Number(pull_request),
      })),
  },
});
