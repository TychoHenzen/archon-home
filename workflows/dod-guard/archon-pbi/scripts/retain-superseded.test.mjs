import assert from "node:assert/strict";
import { writeFileSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { previewRetention, applyRetention } from "./retain-superseded.mjs";
import { checkoutOf } from "./retention-read.mjs";

const ownerId = "817fdfa2-33f4-4793-9557-95981be25336";
const branch = "codex/253-delivery";

function fixture(t) {
  const root = realpathSync(initRepo(t, "retention-repo-"));
  writeFileSync(join(root, "file.txt"), "base\n");
  writeFileSync(join(root, "staged.txt"), "base\n");
  commitAll(root);
  const old = git(root, ["rev-parse", "HEAD"]).trim();
  const dir = realpathSync(scratch(t, "retention-worktree-"));
  const path = join(dir, "owned");
  git(root, ["worktree", "add", "-b", branch, path]);
  writeFileSync(join(path, "file.txt"), "unstaged\n");
  writeFileSync(join(path, "staged.txt"), "staged\n");
  git(path, ["add", "staged.txt"]);
  writeFileSync(join(path, "untracked.txt"), "untracked\n");
  const request = { intent: "superseded", repository: "owner/repo", issue: 253, pull: 258,
    owner: ownerId, head: "0455154efa326393728c2ddcf9cb7ceeaf6ece8f" };
  const owner = { id: ownerId, status: "cancelled", workflow: "pbi-build-work",
    issue: "253", worktreeLive: true, envId: "env", path };
  const read = () => ({ owner, environment: { id: "env", path }, live: false,
    checkout: checkoutOf(root, owner, request),
    pull: { head: request.head, remoteHead: request.head, branch, issue: 253, open: true, draft: true,
      sameRepository: true, defaultBase: true, green: true, unreviewed: true },
    comparison: { base: old, mergeBase: old, descendant: true },
  });
  const evidenceDir = join(realpathSync(scratch(t, "retention-evidence-")), "proof");
  return { root, path, request, old, read, evidenceDir };
}

test("retention preserves actual dirty and staged files, index diff, local branch and backup", (t) => {
  const f = fixture(t);
  const preview = previewRetention(f.root, f.request, f.read);
  const result = applyRetention(f.root, f.request, {
    authoritySha: preview.authoritySha, evidenceDir: f.evidenceDir, deps: { read: f.read },
  });
  assert.equal(result.checkout.head, f.old);
  assert.equal(git(f.path, ["rev-parse", "HEAD"]).trim(), f.old);
  assert.equal(git(f.path, ["branch", "--show-current"]).trim(), result.branch);
  assert.equal(git(f.root, ["rev-parse", branch]).trim(), f.old);
  for (const file of ["file.txt", "staged.txt", "untracked.txt"]) {
    assert.deepEqual(readFileSync(join(f.path, file)), readFileSync(join(f.evidenceDir, "working-files", file)));
  }
  assert.equal(preview.plan.checkout.diffSha, result.checkout.diffSha);
  assert.equal(preview.plan.checkout.stagedSha, result.checkout.stagedSha);
  assert.equal(result.checkout.files.length, 3);
});

test("changes after preview refuse before preservation or switch", (t) => {
  const f = fixture(t);
  const preview = previewRetention(f.root, f.request, f.read);
  writeFileSync(join(f.path, "untracked.txt"), "changed\n");
  assert.throws(() => applyRetention(f.root, f.request, {
    authoritySha: preview.authoritySha, evidenceDir: f.evidenceDir,
    deps: { read: f.read, preserve: () => assert.fail("unexpected preserve"),
      switch: () => assert.fail("unexpected switch") },
  }), /preview changed/u);
  assert.equal(git(f.path, ["branch", "--show-current"]).trim(), branch);
});

test("a new owner after the private backup refuses without switching", (t) => {
  const f = fixture(t);
  const preview = previewRetention(f.root, f.request, f.read);
  let reads = 0;
  const read = () => ({ ...f.read(), live: ++reads > 1 });
  assert.throws(() => applyRetention(f.root, f.request, {
    authoritySha: preview.authoritySha, evidenceDir: f.evidenceDir,
    deps: { read, preserve: () => f.evidenceDir, switch: () => assert.fail("unexpected switch") },
  }), /active owner/u);
  assert.equal(git(f.path, ["branch", "--show-current"]).trim(), branch);
});
