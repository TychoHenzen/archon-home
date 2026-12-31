import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import {
  candidateRef, localCandidates, migrateFlatCandidate, requireCanonicalCandidates,
} from "./conflict-candidates.mjs";
import { preserveForInspection } from "./conflict-checkout.mjs";
import { publishBranch } from "./publish.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";

const branch = "codex/53-example";
const flat = "refs/archon/conflict-candidates/53";
const backup = sha => `refs/archon/conflict-migrations/53/${sha}`;

test("legacy flat conflict candidate migrates before a second candidate is archived", t => {
  const { repo, origin } = issueBranch(t, branch);
  const remote = onGitHub(origin, branch);
  const legacy = commitFile(repo, "old.txt");
  git(repo, ["update-ref", flat, legacy]);
  const next = commitFile(repo, "next.txt");
  assert.throws(() => git(repo, ["update-ref", candidateRef(53, next), next]), /cannot lock ref/u);
  const out = preserveForInspection(repo, branch, 53);
  assert.deepEqual(out.localCandidate.split(","), [legacy, next].sort());
  assert.equal(git(repo, ["rev-parse", candidateRef(53, legacy)]), legacy);
  assert.equal(git(repo, ["rev-parse", candidateRef(53, next)]), next);
  assert.equal(onGitHub(origin, branch), remote);
  assert.equal(publishBranch(repo, { branch, issue: 53 }).pendingConflict, true);
});

test("interrupted migration stays guarded and resumes without losing the candidate", t => {
  const { repo } = issueBranch(t, branch);
  const legacy = commitFile(repo, "old.txt");
  git(repo, ["update-ref", flat, legacy]);
  git(repo, ["update-ref", backup(legacy), legacy]);
  git(repo, ["update-ref", "-d", flat, legacy]);
  assert.deepEqual(localCandidates(repo, 53), [legacy]);
  assert.throws(() => requireCanonicalCandidates(repo, 53), /migration is incomplete/u);
  assert.equal(publishBranch(repo, { branch, issue: 53 }).pendingConflict, true);
  migrateFlatCandidate(repo, 53);
  migrateFlatCandidate(repo, 53);
  assert.doesNotThrow(() => requireCanonicalCandidates(repo, 53));
  assert.deepEqual(localCandidates(repo, 53), [legacy]);
  assert.equal(git(repo, ["rev-parse", candidateRef(53, legacy)]), legacy);
  assert.throws(() => git(repo, ["rev-parse", "--verify", backup(legacy)]));
});

test("conflicting migration backup leaves the original flat ref untouched", t => {
  const { repo } = issueBranch(t, branch);
  const old = commitFile(repo, "old.txt");
  const wrong = commitFile(repo, "wrong.txt");
  git(repo, ["update-ref", flat, old]);
  git(repo, ["update-ref", backup(old), wrong]);
  assert.throws(() => migrateFlatCandidate(repo, 53), /unexpected commit/u);
  assert.equal(git(repo, ["rev-parse", flat]), old);
  assert.equal(git(repo, ["rev-parse", backup(old)]), wrong);
});

for (const stage of ["flat", "canonical"]) {
  test("resume an interrupted migration with backup and " + stage + " both present", t => {
    const { repo } = issueBranch(t, branch);
    const sha = commitFile(repo, "old.txt");
    git(repo, ["update-ref", backup(sha), sha]);
    git(repo, ["update-ref", stage === "flat" ? flat : candidateRef(53, sha), sha]);
    migrateFlatCandidate(repo, 53);
    assert.deepEqual(localCandidates(repo, 53), [sha]);
    assert.equal(git(repo, ["rev-parse", candidateRef(53, sha)]), sha);
    assert.throws(() => git(repo, ["rev-parse", "--verify", backup(sha)]));
    assert.throws(() => git(repo, ["rev-parse", "--verify", flat]));
  });
}
