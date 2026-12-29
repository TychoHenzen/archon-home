import { keptName } from "./publish.mjs";
import { commitOf, count, git, tracking } from "./refs.mjs";

// Conflict triage must start at the forge's exact PR head, even when a
// stranded local candidate does not include today's protected main. Do not
// promote it before solving the conflict. Keep it under a local archival ref;
// only the later triage publish path may send a verified resolved candidate.
const ABSENT = "0".repeat(40);
export const conflictCandidateRef = (issue) => `refs/archon/conflict-candidates/${issue}`;

export function preserveForInspection(repo, branch, issue) {
  const sha = commitOf(repo, `refs/heads/${branch}`);
  const remote = commitOf(repo, tracking(branch));
  const pendingRef = conflictCandidateRef(issue);
  const pending = commitOf(repo, pendingRef);
  if (!remote) throw new Error(`Cannot inspect ${branch}: the fetched PR head is missing`);
  if (!sha || count(repo, `${remote}..${sha}`) === 0) {
    return { branch, sha, pushed: 0, kept: "", localCandidate: pending };
  }
  const kept = keptName(issue, sha);
  const ref = `refs/heads/${kept}`;
  if (commitOf(repo, ref) !== sha) git(repo, ["update-ref", ref, sha, ABSENT]);
  if (pending && pending !== sha) {
    throw new Error(
      `Multiple local conflict candidates (${pending}, ${sha}); keep both and reconcile before continuing`,
    );
  }
  if (!pending) git(repo, ["update-ref", pendingRef, sha, ABSENT]);
  return { branch, sha, pushed: 0, kept, localOnly: true, localCandidate: sha };
}
