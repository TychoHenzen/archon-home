// An issue branch whose local copy holds commits that GitHub's copy lacks.
// Every worktree of a repository shares its branch refs, so a stage that
// commits and stops before it pushes leaves the branch ahead of GitHub for
// every later run. The switch to the branch then found it ahead and failed
// with "<branch> is not at origin/<branch>", run after run: on 2026-12-10
// archon-home #43 and write-off #138 parked that way (#111).
//
// publishBranch puts every commit of a local issue branch on GitHub, and
// never by a force-push. A branch ahead of GitHub's copy is pushed to it. A
// branch that GitHub's copy has also moved past, as when GitHub merged the
// base into it, goes to a new `kept/<issue>-<commit>` branch instead, since
// only a force-push could put it over GitHub's copy. settle runs it after
// every stage (pbi.mjs), the switch to a pull request's branch runs it
// through checkoutBranch (pbi-step's checkout node), and the plain build runs
// it before its start resets the branch to GitHub's copy (build-start.mjs).
import { spawnSync } from "node:child_process";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";

export function git(repo, args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout.trim();
}

// The commit a ref names, or "" when there is no such ref.
function commitOf(repo, ref) {
  const result = spawnSync("git", ["rev-parse", "--verify", "-q", `${ref}^{commit}`], {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

const tracking = (branch) => `refs/remotes/origin/${branch}`;
const count = (repo, ...revisions) => Number(git(repo, ["rev-list", "--count", ...revisions]));

// The commit GitHub's copy of `branch` is at, or "" when GitHub has none.
function remoteHead(repo, branch) {
  return git(repo, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]).split(/\s+/u)[0] ?? "";
}

// #88 names a kept branch the same way: outside the codex/<issue>- names, so
// no queue takes it for the issue's own branch, and one per kept commit.
export const keptName = (issue, sha) => `kept/${issue}-${sha.slice(0, 12)}`;

// A plain push, which GitHub refuses unless it fast-forwards `target`, read
// back from GitHub before it counts (working-defaults: confirm every push).
function pushTo(repo, sha, target) {
  git(repo, ["push", "-q", "origin", `${sha}:refs/heads/${target}`]);
  const landed = remoteHead(repo, target);
  if (landed !== sha) {
    throw new Error(`origin/${target} is at ${landed.slice(0, 8) || "nothing"} after the push, not ${sha.slice(0, 8)}`);
  }
}

// Puts the commits that only the local `branch` holds on GitHub. Returns
// `{ branch, sha, pushed, kept }`: the local branch's commit, how many
// commits went to GitHub's copy of the branch, and the kept/ branch that
// took them instead, or "".
//
// A branch GitHub has none of is pushed only with `create`, which settle
// passes for the leftovers it has just committed, as it always has. Without
// it the branch stays local: GitHub deletes a merged pull request's branch,
// and that branch must not come back. Without `create`, a branch counts as
// one GitHub has only once this repository has fetched or pushed it, so a
// branch no run has published yet costs no network call either.
export function publishBranch(repo, { branch, issue, create = false }) {
  const sha = commitOf(repo, `refs/heads/${branch}`);
  const none = { branch, sha, pushed: 0, kept: "" };
  const known = commitOf(repo, tracking(branch));
  // ASSUMPTION: a commit GitHub's copy held at the last fetch is still on
  // GitHub, since nothing force-pushes an issue branch. So a branch the
  // last fetch already holds needs no network call.
  if (!sha || (known && count(repo, `${tracking(branch)}..${sha}`) === 0) || (!known && !create)) {
    return none;
  }
  if (!remoteHead(repo, branch)) {
    if (!create) {
      return none;
    }
    const pushed = count(repo, sha, "--not", "--remotes=origin");
    pushTo(repo, sha, branch);
    return { ...none, pushed };
  }
  git(repo, ["fetch", "-q", "origin", `+refs/heads/${branch}:${tracking(branch)}`]);
  const ahead = count(repo, `${tracking(branch)}..${sha}`);
  if (ahead === 0) {
    return none;
  }
  if (count(repo, `${sha}..${tracking(branch)}`) === 0) {
    pushTo(repo, sha, branch);
    git(repo, ["update-ref", tracking(branch), sha]);
    return { ...none, pushed: ahead };
  }
  const kept = keptName(issue, sha);
  pushTo(repo, sha, kept);
  return { ...none, kept };
}

// What publishBranch did, in a sentence for the run's log.
export function publishNote({ branch, sha, pushed, kept }, head = "") {
  if (kept) {
    const from = head ? `, and ${branch} now starts from GitHub's ${head}` : "";
    return `${branch} and GitHub's copy had both moved, so its local commits are kept as ${sha} on ${kept}${from}.`;
  }
  if (pushed > 0) {
    return `${pushed} commit${pushed === 1 ? "" : "s"} only the local ${branch} held went to GitHub, which now ends at ${sha}.`;
  }
  return "";
}

// pbi-step's checkout node: the switch to a pull request's branch, from a
// clean checkout, with the branch's local-only commits on GitHub first. A
// local branch behind GitHub's copy fast-forwards, one ahead of it is pushed,
// and one that both moved is kept on a kept/ branch and then moved to
// GitHub's copy, so the stage always starts from GitHub's commit. The first
// submodule update puts back a submodule an earlier root's branch left
// behind, which would otherwise fail the clean check; the last one checks
// out each submodule at the commit the branch records.
export function checkoutBranch(repo, { branch, issue }) {
  syncSubmodules(repo);
  const dirty = git(repo, ["status", "--porcelain"]);
  if (dirty) {
    throw new Error(`checkout is not clean before switching to ${branch}:\n${dirty}`);
  }
  git(repo, ["fetch", "-q", "origin", `+refs/heads/${branch}:${tracking(branch)}`]);
  const published = publishBranch(repo, { branch, issue });
  if (!published.sha) {
    git(repo, ["switch", "-q", "--track", `origin/${branch}`]);
  } else if (published.kept) {
    git(repo, ["switch", "-q", "-C", branch, `origin/${branch}`]);
  } else {
    git(repo, ["switch", "-q", branch]);
    git(repo, ["merge", "-q", "--ff-only", `origin/${branch}`]);
  }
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
    checkout: ({ branch, issue, repo }) => JSON.stringify(checkoutBranch(repo, { branch, issue: issueOf(issue) })),
  },
});
