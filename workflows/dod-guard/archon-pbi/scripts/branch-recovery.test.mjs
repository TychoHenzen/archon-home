import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git } from "../../archon-shared/scripts/testing.mjs";
import { checkoutBranch } from "./branch.mjs";
import { verifyBeforePush } from "./pack-candidate.mjs";
import { keptName, publishBranch } from "./publish.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";
const headOf = (repo) => git(repo, ["rev-parse", "HEAD"]);

test("branch recovery pushes its exact verified commit once to the intended issue ref", (t) => {
  const { repo, origin, switched } = issueBranch(t, BRANCH);
  const stranded = commitFile(repo, "merge.txt", "Merge main into the branch");
  git(repo, ["switch", "-q", "--detach"]);
  const out = switched();
  assert.deepEqual([out.head, out.pushed, out.kept], [stranded, 1, ""]);
  assert.equal(onGitHub(origin, BRANCH), stranded);
  assert.equal(headOf(repo), stranded);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});

test("conflict triage preserves its local candidate without publishing it", (t) => {
  const { repo, origin, base, dir } = issueBranch(t, BRANCH);
  writeFileSync(join(repo, "a.txt"), "issue version\n");
  commitAll(repo, "Change a.txt on the issue");
  git(repo, ["push", "-q", "origin", BRANCH]);
  const remote = onGitHub(origin, BRANCH);
  const local = commitFile(repo, "spawn-fix.txt", "Keep the local fix available");
  git(repo, ["switch", "-q", base]);
  writeFileSync(join(repo, "a.txt"), "protected main version\n");
  commitAll(repo, "Change a.txt on main");
  git(repo, ["push", "-q", "origin", base]);
  const protectedHead = headOf(repo);
  const pick = { branch: BRANCH, issue: 3, owner: "conflict-triage", dir, repository: "TychoHenzen/odd-assembly" };
  const deps = { guardedIdentity: () => ({ read: "odd", write: "odd" }) };

  assert.throws(() => checkoutBranch(repo, { ...pick, issue: 4 }, deps), /not the selected issue/u);
  assert.equal(headOf(repo), protectedHead);
  const out = checkoutBranch(repo, pick, deps);
  assert.equal(out.head, remote);
  assert.equal(out.localOnly, true);
  assert.equal(out.local_candidate, local);
  assert.equal(git(repo, ["rev-parse", `refs/archon/conflict-candidates/3/${local}`]), local);
  assert.equal(out.pushed, 0);
  assert.equal(git(repo, ["rev-parse", out.kept]), local);
  assert.equal(git(origin, ["for-each-ref", "--format=%(objectname)", `refs/heads/${out.kept}`]), "");
  assert.equal(onGitHub(origin, BRANCH), remote);
  assert.equal(headOf(repo), remote);
  assert.throws(() => git(repo, ["merge", "--no-commit", protectedHead]));
  assert.equal(git(repo, ["diff", "--name-only", "--diff-filter=U"]), "a.txt");
  git(repo, ["merge", "--abort"]);
  const later = commitFile(repo, "later.txt", "Second unpublished repair");
  assert.equal(publishBranch(repo, { branch: BRANCH, issue: 3 }).pendingConflict, true);
  assert.equal(onGitHub(origin, BRANCH), remote);
  const resumed = checkoutBranch(repo, pick, deps);
  assert.equal(resumed.head, remote);
  assert.equal(resumed.local_candidate, [later, local].sort().join(","));

  git(repo, ["remote", "set-url", "origin", "https://github.com/TychoHenzen/odd-assembly.git"]);
  assert.throws(
    () => verifyBeforePush(repo, { head: local, target: BRANCH, repository: "TychoHenzen/odd-assembly" }, {
      liveHead: () => protectedHead,
    }),
    /protected base/u,
  );
});

test("a diverged branch's commit is kept on a kept/ branch", (t) => {
  const { repo, origin, moveOnGitHub, checkout } = issueBranch(t, BRANCH);
  const local = commitFile(repo, "local.txt");
  git(repo, ["switch", "-q", "--detach"]);
  const remote = moveOnGitHub();
  const result = checkout();
  assert.equal(result.status, 0, result.stderr);
  const kept = keptName(3, local);
  assert.equal(kept, `kept/3-${local.slice(0, 12)}`);
  assert.ok(result.stdout.includes(kept) && result.stdout.includes(local));
  const out = JSON.parse(result.stdout);
  assert.deepEqual([out.head, out.pushed, out.kept], [remote, 0, kept]);
  const note = [
    `${BRANCH}'s local commits that GitHub's copy cannot take`,
    ` are kept as ${local} on ${kept},`,
    ` and ${BRANCH} starts from GitHub's ${remote}.`,
  ].join("");
  assert.equal(out.note, note);
  assert.equal(onGitHub(origin, kept), local);
  assert.equal(onGitHub(origin, BRANCH), remote);
  assert.equal(headOf(repo), remote);
});
