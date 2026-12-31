import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { preserveForInspection } from "./conflict-checkout.mjs";
import { installAfterMove } from "./deps.mjs";
import { withNote } from "./index-lock.mjs";
import { beginStep, unsettledNote } from "./open-step.mjs";
import { guardedIdentity } from "./pack-identity.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import { commitOf, fetchBranch, git, tracking } from "./refs.mjs";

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

export function switchBranch(
  repo,
  { branch, issue, owner, dir, interrupted, lock, repository, reviewHead },
  deps,
) {
  const identity = deps.guardedIdentity ?? guardedIdentity;
  const inspectOnly = owner === "conflict-triage" && identity(repo, { target: branch, repository });
  assertInspectionTarget(branch, issue, inspectOnly);
  fetchReviewBranch(repo, branch, reviewHead, deps);
  const published = publicationForSwitch(repo, { branch, issue, owner, repository, reviewHead, inspectOnly });
  levelWithGitHub(repo, branch, published);
  syncSubmodules(repo);
  const head = git(repo, ["rev-parse", "HEAD"]);
  assertReviewHead(head, reviewHead, "pull request head changed before review");
  if (head !== commitOf(repo, tracking(branch))) {
    throw new Error(`${branch} is not at origin/${branch}`);
  }
  const sent = published.localOnly
    ? `Local-only commit ${published.sha} is preserved as ${published.kept}; no push made before conflict triage.`
    : publishNote(published, head);
  const installed = withNote(sent, () => installAfterMove({ repo }));
  beginStep(dir, { issue, owner, branch });
  const note = [lock, interrupted && unsettledNote(interrupted), sent, installed];
  const local_candidate = published.localCandidate ?? "";
  return { ...published, head, interrupted, aside: "", local_candidate, note: note.filter(Boolean).join(" ") };
}

function assertInspectionTarget(branch, issue, inspectOnly) {
  if (inspectOnly && !branch.startsWith(`codex/${issue}-`)) {
    throw new Error(`Cannot inspect ${branch}: it is not the selected issue #${issue}'s branch`);
  }
}

function fetchReviewBranch(repo, branch, reviewHead, deps) {
  (deps.fetchBranch ?? fetchBranch)(repo, branch);
  assertReviewHead(commitOf(repo, tracking(branch)), reviewHead, "pull request head moved before checkout");
}

function assertReviewHead(actual, expected, message) {
  if (expected && actual !== expected) {
    throw new Error(`${message}: expected ${expected}, found ${actual || "no branch"}`);
  }
}

function publicationForSwitch(repo, { branch, issue, owner, repository, reviewHead, inspectOnly }) {
  if (owner === "review-pr") {
    return { branch, sha: reviewHead, pushed: 0, kept: "" };
  }
  return inspectOnly
    ? preserveForInspection(repo, branch, issue)
    : publishBranch(repo, { branch, issue, repository });
}
