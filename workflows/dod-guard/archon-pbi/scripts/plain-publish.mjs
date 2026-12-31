// Plain build finish must use the same pinned protection as recovery for
// Odd Assembly. Other repositories keep their existing ordinary publisher.
import { pushed, someOf } from "./build-start.mjs";
import { changedPaths } from "./checkout.mjs";
import { pushChecked } from "./pack-candidate.mjs";
import { guardedIdentity } from "./pack-identity.mjs";
import { git, remoteHead } from "./refs.mjs";

const AGAIN = "Someone fixes what the message names, then the queue runs the build again.";

export function leftBehind(repo, { issue, branch, base }) {
  const current = git(repo, ["branch", "--show-current"]);
  if (current !== branch) {
    const found = current || "a detached HEAD";
    return { stop: [`#${issue}'s implementation left the checkout on ${found}, not ${branch}.`, AGAIN] };
  }
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    const paths = `#${issue}'s implementation left uncommitted paths: ${someOf(dirty)}.`;
    return { stop: [paths, "Someone reads the kept edits that the stop's report names, if any of them is wanted."] };
  }
  const ahead = Number(git(repo, ["rev-list", "--count", `origin/${base}..HEAD`]));
  return ahead === 0 ? { stop: [`#${issue}'s implementation committed nothing on ${branch}.`, AGAIN] } : { ahead };
}

export function publishPlain(repo, { branch, repository }, deps = {}) {
  if (!(deps.identity ?? guardedIdentity)(repo, { target: branch, repository })) {
    return (deps.ordinary ?? pushed)(repo, branch);
  }
  const head = git(repo, ["rev-parse", "HEAD"]);
  const trustedHead = (deps.remoteHead ?? remoteHead)(repo, branch);
  if (!trustedHead) throw new Error("Odd Assembly plain build's issue branch has no verified remote head");
  git(repo, ["merge-base", "--is-ancestor", trustedHead, head]);
  (deps.checked ?? pushChecked)(repo, {
    head, target: branch, repository, trustedHead, sourceRef: `refs/heads/${branch}`, sourceTip: head,
  });
  return head;
}
