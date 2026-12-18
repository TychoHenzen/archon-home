// #206: a switch that fails after it saved an unfinished step's leftovers on a
// kept/ branch says where they went, because a retry finds a clean checkout.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { issueBranch, onGitHub } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";

test("Keeps: a switch that fails after the save still names the kept/ branch", (t) => {
  const { repo, origin, switched, checkout } = issueBranch(t, BRANCH);
  switched();
  writeFileSync(join(repo, "left.txt"), "left by the step\n");
  // The save lands, then the branch is gone from GitHub for the fetch that follows.
  const hook = join(origin, "hooks", "post-receive");
  writeFileSync(hook, `#!/bin/sh\ngit update-ref -d refs/heads/${BRANCH}\n`, { mode: 0o755 });
  const result = checkout();
  assert.equal(result.status, 2);
  const branch = git(origin, ["branch", "--list", "kept/*"]).trim();
  assert.ok(branch, result.stderr);
  assert.ok(result.stderr.includes(`on ${branch}`), result.stderr);
  assert.ok(result.stderr.includes(`commit ${onGitHub(origin, branch)}`), result.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});
