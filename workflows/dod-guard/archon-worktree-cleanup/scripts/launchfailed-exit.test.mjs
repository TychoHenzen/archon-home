// The exit code of `launchfailed.mjs run`: 0 for a registered folder that is
// gone, 1 for a git that fails in a real repository.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "./cleanup.mjs";
import { runCleanup } from "./launchfailed.mjs";
import { fakeArchon, remoteProject } from "./testing/launchfailed.mjs";

test("the run command exits 0 when a registered folder is gone", (t) => {
  const gone = join(scratch(t, "wt-scratchpad-"), "probe2");
  const { archon } = fakeArchon({ [gone]: {} });

  const result = runCleanup({}, { archon, git: runGit });

  assert.equal(result.code, 0);
  assert.equal(result.err, undefined);
  assert.equal(JSON.parse(result.out).kept.length, 1);
});

test("the run command exits 1 and names the cause when git fails in a real repository", (t) => {
  const broken = remoteProject(t);
  const { archon } = fakeArchon({ [broken.repo]: {} });
  const unreadable = (cwd, args) =>
    cwd === broken.repo && args[0] === "worktree" && args[1] === "list"
      ? { status: 128, stdout: "", stderr: "fatal: unable to read the index\n" }
      : runGit(cwd, args);

  const result = runCleanup({}, { archon, git: unreadable });

  assert.equal(result.code, 1);
  assert.equal(result.err, "1 locked worktree failed: fatal: unable to read the index");
});
