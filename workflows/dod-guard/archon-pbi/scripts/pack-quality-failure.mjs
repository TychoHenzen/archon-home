// Only a completed pinned quality gate's exit 1 can authorize local repair.
// The candidate is never published until that same guarded publisher passes.
import { join } from "node:path";
import { GATE, ToolExitError } from "./pack-candidate-tools.mjs";
import { changedPaths } from "./checkout.mjs";
import { guardedIdentity } from "./pack-identity.mjs";
import { currentMain, requireBase } from "./pack-provenance.mjs";
import { commitOf, git, remoteHead, tracking } from "./refs.mjs";

export class CandidateQualityFailure extends Error {
  constructor(cause, { head, base, branch, remote }) {
    super(cause.message, { cause });
    this.head = head;
    this.base = base;
    this.branch = branch;
    this.remote = remote;
  }
}

function sameCandidate(repo, branch, failure) {
  return failure.branch === branch && commitOf(repo, `refs/heads/${branch}`) === failure.head
    && commitOf(repo, tracking(branch)) === failure.remote;
}
const sha = (value) => /^[a-f0-9]{40}$/u.test(value ?? "");

// Fail closed if branch, remote, protected base or cleanliness changed since
// the rejected verification. A plain resume uses git switch (no force) so a
// branch owned by another checkout cannot be taken.
function exactFailure({ branch, issue, failure }) {
  return failure instanceof CandidateQualityFailure && branch.startsWith(`codex/${issue}-`) && sha(failure.remote);
}
function eligibleLocal(repo, options, identity) {
  const { branch, repository, failure } = options;
  if (!exactFailure(options) || !sameCandidate(repo, branch, failure)) return false;
  return changedPaths(repo).length === 0 && Boolean(identity(repo, { target: branch, repository }));
}
function unchangedOrigin(repo, { branch, failure }, deps) {
  const remote = (deps.remoteHead ?? remoteHead)(repo, branch);
  const base = (deps.liveHead ?? currentMain)(repo);
  return remote === failure.remote && base === failure.base;
}
function containsBase(repo, failure) {
  try {
    git(repo, ["merge-base", "--is-ancestor", failure.remote, failure.head]);
    requireBase(repo, { base: failure.base, head: failure.head });
    return true;
  } catch {
    return false;
  }
}
export function localQualityRepair(repo, options, deps = {}) {
  const { failure } = options;
  return eligibleLocal(repo, options, deps.identity ?? guardedIdentity)
    && unchangedOrigin(repo, options, deps) && containsBase(repo, failure);
}

export const qualityRepairNote = (failure) =>
  `Unpublished local candidate ${failure.head} failed pinned quality verification. No issue-branch push made. `
  + "Repair the reported findings in this checkout, then rerun the same guarded publication.";
const VERDICT = /quality-pr-gate: (?:\d+ new finding\(s\) block this pull request|Pre-existing quota NOT met:)/u;

export function verifyQuality({ tree, scanner, base, tools }) {
  try {
    tools.run(tree, process.execPath, [join(scanner, GATE), `--base=${base}`]);
  } catch (error) {
    if (error instanceof ToolExitError && error.status === 1 && VERDICT.test(error.message)) {
      throw new CandidateQualityFailure(error, { base });
    }
    throw error;
  }
}
