// Puts on GitHub the commits that only a local issue branch holds (#111),
// never by a force-push. A stage that commits and stops before it pushes
// leaves the branch ahead of GitHub for every later run, which parked
// archon-home #43 and write-off #138 on 2026-12-10.
//
// What can fast-forward GitHub's copy of the branch goes there. The rest goes
// to a new `kept/<issue>-<commit>` branch: the commits GitHub's copy has
// moved past (it merged the base into the branch), and a red test, which
// never reaches the branch.
import { localCandidates } from "./conflict-candidates.mjs";
import { pushChecked } from "./pack-candidate.mjs";
import {
  commitOf, count, fetchBranch, git, greenTip, remoteHead, tracking,
} from "./refs.mjs";

// #88 names a kept branch the same way: outside the codex/<issue>- names, so
// no queue takes it for the issue's own branch, and one per kept commit. Work
// that belongs to no issue's branch (#214) is named for its commit alone.
export const keptName = (issue, sha) => `kept/${issue ? `${issue}-` : ""}${sha.slice(0, 12)}`;

// ASSUMPTION: a commit GitHub's copy held at the last fetch is still on
// GitHub, since nothing force-pushes an issue branch. So a branch the last
// fetch already holds needs no network call, and one it never held is asked
// about only to create it.
function worthAsking(repo, branch, create) {
  const known = commitOf(repo, tracking(branch));
  const local = `refs/heads/${branch}`;
  return known ? count(repo, `${known}..${local}`) > 0 : create;
}

// Fast-forwards GitHub's copy of `branch` to `tip`, if that is one. Returns
// how many commits went.
function advance(repo, { branch, tip, repository, sourceTip, deps }) {
  const ahead = count(repo, `${tracking(branch)}..${tip}`);
  const behind = count(repo, `${tip}..${tracking(branch)}`);
  if (ahead === 0 || behind > 0) {
    return 0;
  }
  const sourceRef = `refs/heads/${branch}`;
  pushChecked(repo, {
    head: tip, target: branch, repository, trustedHead: commitOf(repo, tracking(branch)), sourceRef, sourceTip,
  }, deps);
  git(repo, ["update-ref", tracking(branch), tip]);
  return ahead;
}

// A branch GitHub has none of goes up whole. Returns the commits that went.
function createOnGitHub(repo, { branch, sha, repository, deps }) {
  const pushed = count(repo, sha, "--not", "--remotes=origin");
  pushChecked(repo, {
    head: sha, target: branch, repository, sourceRef: `refs/heads/${branch}`, sourceTip: sha,
  }, deps);
  return pushed;
}

// What GitHub's copy still lacks of `sha` goes to a kept/ branch, named.
function keepRest(repo, { branch, issue, sha }) {
  if (count(repo, `${tracking(branch)}..${sha}`) === 0) {
    return "";
  }
  const kept = keptName(issue, sha);
  pushChecked(repo, { head: sha, target: kept });
  return kept;
}

// Returns `{ branch, sha, pushed, kept }`: the local branch's commit, how
// many commits went to GitHub's copy of the branch, and the kept/ branch that
// took the rest, or "". A branch GitHub has none of is pushed only with
// `create`, which settle passes for the leftovers it has just committed:
// GitHub deletes a merged pull request's branch, and it must not come back.
export function publishBranch(repo, { branch, issue, repository, create = false }, deps = {}) {
  const sha = commitOf(repo, `refs/heads/${branch}`);
  const none = { branch, sha, pushed: 0, kept: "" };
  if (localCandidates(repo, issue).length) return { ...none, pendingConflict: true };
  if (!sha || !worthAsking(repo, branch, create)) {
    return none;
  }
  const remote = deps.remoteHead ?? remoteHead;
  if (!remote(repo, branch)) {
    const made = create ? createOnGitHub(repo, { branch, sha, repository, deps }) : 0;
    return { ...none, pushed: made };
  }
  (deps.fetchBranch ?? fetchBranch)(repo, branch);
  const pushed = advance(repo, {
    branch, tip: greenTip(repo, sha), repository, sourceTip: sha, deps,
  });
  return { ...none, pushed, kept: keepRest(repo, { branch, issue, sha }) };
}

// What publishBranch did, in a sentence for the run's log. `head` is the
// commit the branch starts from afterwards, when the caller moved it.
export function publishNote({ branch, sha, pushed, kept, pendingConflict }, head = "") {
  if (pendingConflict) return "Unreconciled conflict candidates remain local; no issue-branch push made.";
  const notes = [];
  if (pushed > 0) {
    const some = `${pushed} commit${pushed === 1 ? "" : "s"}`;
    notes.push(`${some} only the local ${branch} held went to GitHub.`);
  }
  if (kept) {
    const from = head ? `, and ${branch} starts from GitHub's ${head}` : "";
    const lead = `${branch}'s local commits that GitHub's copy cannot take`;
    notes.push(`${lead} are kept as ${sha} on ${kept}${from}.`);
  }
  return notes.join(" ");
}
