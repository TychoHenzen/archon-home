import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DOD_GUARD } from "../../archon-shared/scripts/dod-guard.mjs";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { candidateRef, localCandidates, migrateFlatCandidate } from "./conflict-candidates.mjs";
import { publishTriage } from "./triage-publish.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";

test("the triage entrypoint refuses unreconciled repairs and clears every exact ref after native push", async t => {
  const branch = "codex/75-board-gates";
  const { repo, origin, base, dir } = issueBranch(t, branch);
  const trustedHead = commitFile(repo, "issue.txt");
  git(repo, ["push", "-q", "origin", branch]);
  const pending = commitFile(repo, "candidate.txt");
  git(repo, ["update-ref", candidateRef(75, pending), pending]);
  const later = commitFile(repo, "later.txt");
  git(repo, ["update-ref", candidateRef(75, later), later]);
  git(repo, ["reset", "--hard", trustedHead]);
  git(repo, ["switch", "-q", base]);
  const recordedBase = commitFile(repo, "protected.txt");
  git(repo, ["switch", "-q", branch]);
  git(repo, ["merge", "--no-ff", "-m", "Resolve against protected main", recordedBase]);
  const mergeSha = git(repo, ["rev-parse", "HEAD"]);
  const repository = "TychoHenzen/odd-assembly";
  const file = join(dir, "triage-state.json");
  const state = { repository, pullNumber: 75, branch, mergeSha, trustedHead, recordedBase };
  const writes = [];
  const deps = {
    repo,
    verify: () => ({ confirm: () => writes.push("verified") }),
    createClient: () => ({ getPullRequest: () => ({ headSha: trustedHead, baseSha: recordedBase }) }),
  };
  const launch = () => publishTriage(
    [DOD_GUARD, repository, "75", "75", file, [pending, later].sort().join(",")], deps,
  );
  writeFileSync(file, JSON.stringify(state));
  await assert.rejects(launch, /must be reconciled/u);
  assert.deepEqual(writes, []);
  assert.equal(onGitHub(origin, branch), trustedHead);
  state.localCandidateReconciliation = [pending, later].map(candidate => ({
    candidate, merge: mergeSha, disposition: "already-covered", evidence: "fixture",
  }));
  writeFileSync(file, JSON.stringify(state));
  const backup = sha => `refs/archon/conflict-migrations/75/${sha}`;
  git(repo, ["update-ref", backup(pending), pending]);
  git(repo, ["update-ref", "-d", candidateRef(75, pending), pending]);
  await assert.rejects(launch, /migration is incomplete/u);
  assert.equal(onGitHub(origin, branch), trustedHead);
  assert.equal(git(repo, ["rev-parse", backup(pending)]), pending);
  git(repo, ["update-ref", backup(later), later]);
  git(repo, ["update-ref", "-d", candidateRef(75, later), later]);
  git(repo, ["update-ref", "refs/archon/conflict-candidates/75", pending]);
  await assert.rejects(launch, /migration is incomplete/u);
  assert.equal(onGitHub(origin, branch), trustedHead);
  assert.equal(git(repo, ["rev-parse", "refs/archon/conflict-candidates/75"]), pending);
  assert.deepEqual(writes, []);
  migrateFlatCandidate(repo, 75);
  assert.equal((await launch()).remoteHead, mergeSha);
  assert.deepEqual(writes, ["verified"]);
  assert.deepEqual(localCandidates(repo, 75), []);
});
