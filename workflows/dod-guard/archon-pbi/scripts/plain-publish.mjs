// Plain build finish must use the same pinned protection as recovery for
// Odd Assembly. Other repositories keep their existing ordinary publisher.
import { pushed } from "./build-start.mjs";
import { pushChecked } from "./pack-candidate.mjs";
import { guardedIdentity } from "./pack-identity.mjs";
import { git, remoteHead } from "./refs.mjs";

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
