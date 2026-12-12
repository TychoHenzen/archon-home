// pbi-step's checkout node: the switch to a pull request's branch, from a
// clean checkout, with the branch's local-only commits on GitHub first
// (publish.mjs). A local branch behind GitHub's copy fast-forwards, and one
// that holds commits GitHub could not take, because both moved or because a
// red test sits on it, is moved to GitHub's copy once those commits are on a
// kept/ branch. So a stage always starts from GitHub's commit, and the switch
// no longer fails with "<branch> is not at origin/<branch>" (#111).
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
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

// The first submodule update puts back a submodule an earlier root's branch
// left behind, which would otherwise fail the clean check. The last one
// checks out each submodule at the commit the branch records.
export function checkoutBranch(repo, { branch, issue }) {
  syncSubmodules(repo);
  const dirty = git(repo, ["status", "--porcelain"]);
  if (dirty) {
    const why = `checkout is not clean before switching to ${branch}`;
    throw new Error(`${why}:\n${dirty}`);
  }
  fetchBranch(repo, branch);
  const published = publishBranch(repo, { branch, issue });
  levelWithGitHub(repo, branch, published);
  syncSubmodules(repo);
  const head = git(repo, ["rev-parse", "HEAD"]);
  if (head !== commitOf(repo, tracking(branch))) {
    throw new Error(`${branch} is not at origin/${branch}`);
  }
  return { ...published, head, note: publishNote(published, head) };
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
  name: "branch.mjs",
  required: ["branch", "issue", "repo"],
  commands: {
    checkout: ({ branch, issue, repo }) =>
      JSON.stringify(checkoutBranch(repo, { branch, issue: issueOf(issue) })),
  },
});
