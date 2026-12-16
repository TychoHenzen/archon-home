// A project whose whole merged cleanup threw, as Archon prints it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanup, exitCode, readMergedPass, sweep, PASSES } from "./cleanup.mjs";

// What Archon 0.19 prints for two projects: the first cleaned one worktree and
// skipped one, the second threw, so Archon printed its error and counted it as
// one failed. The error is two lines long, as a failed command's usually is.
const PROJECT_ERROR = "Command failed: gh pr list --repo o/web\nHTTP 502: Bad Gateway";
const ARCHON_0_19 = {
  status: 1,
  stdout:
    "Finding worktrees covered by Git integration or eligible pull requests, " +
    "and ended runs' worktrees whose commits are all on the remote...\n\n" +
    "Checking https://github.com/o/game.git...\n  Cleaned: archon/task-done\n" +
    "  Skipped: codex/310-open (PR is open (active review))\n\n" +
    "Checking https://github.com/o/web.git...\n\n" +
    "Merged cleanup complete: 1 cleaned, 1 skipped, 1 failed\n",
  stderr:
    '{"level":40,"codebaseId":"c1","msg":"merged_cleanup_failed"}\n' +
    `  Error processing codebase: ${PROJECT_ERROR}\n`,
};

test("a project whose cleanup threw is reported with its error and the others' cleaned and skipped worktrees", () => {
  const pass = readMergedPass(ARCHON_0_19);
  assert.deepEqual(pass.cleaned, ["archon/task-done"]);
  assert.deepEqual(pass.skipped, [{ branch: "codex/310-open", reason: "PR is open (active review)" }]);
  assert.deepEqual(pass.failed, [{ branch: null, error: PROJECT_ERROR }]);
  assert.deepEqual(pass.refused, []);
});

test("a project's error and a worktree's failure in one pass are both reported, each with its own lines", () => {
  const pass = readMergedPass({
    ...ARCHON_0_19,
    stdout: ARCHON_0_19.stdout.replace("1 failed", "3 failed"),
    stderr:
      "  Failed: archon/task-b (Command failed: git -C C:\\Projects\\game worktree remove C:\\wt\\task-b\n" +
      "fatal: something else\n (exit code 128))\n" +
      `  Error processing codebase: ${PROJECT_ERROR}\n` +
      "  Failed: archon/task-c (Command failed: gh pr view\nnetwork down)\n",
  });
  assert.deepEqual(pass.cleaned, ["archon/task-done"]);
  assert.deepEqual(
    pass.failed.map(({ branch }) => branch),
    ["archon/task-b", "archon/task-c", null],
  );
  assert.match(pass.failed[0].error, /fatal: something else/u);
  assert.doesNotMatch(pass.failed[0].error, /Error processing codebase/u);
  assert.equal(pass.failed[1].error, "Command failed: gh pr view\nnetwork down");
  assert.equal(pass.failed[2].error, PROJECT_ERROR);
});

test("an error line that Archon's summary does not count still means the format changed", () => {
  assert.throws(
    () => readMergedPass({ ...ARCHON_0_19, stdout: ARCHON_0_19.stdout.replace("1 failed", "0 failed") }),
    /format changed/u,
  );
  assert.throws(
    () => readMergedPass({ ...ARCHON_0_19, stdout: ARCHON_0_19.stdout.replace("1 failed", "2 failed") }),
    /format changed/u,
  );
});

test("a project's error fails the merged pass, and the worktrees cleaned and skipped stay in its report", () => {
  const noGit = () => assert.fail("no git");
  const sweepOnce = sweep(PASSES.merged, { includeClosed: false }, { archon: () => ARCHON_0_19, git: noGit });
  assert.deepEqual(sweepOnce.cleaned, ["archon/task-done"]);
  assert.deepEqual(sweepOnce.skipped, [{ branch: "codex/310-open", reason: "PR is open (active review)" }]);
  assert.deepEqual(sweepOnce.failed, [{ branch: null, error: PROJECT_ERROR }]);

  const stale = { status: 0, stdout: "Cleanup complete: 0 cleaned, 0 skipped, 0 failed\n", stderr: "" };
  const report = cleanup({
    includeClosed: false,
    archon: (args) => (args.includes("--merged") ? ARCHON_0_19 : stale),
    git: noGit,
  });
  assert.equal(report.merged.failed.length, 1);
  assert.equal(report.merged.failed[0].error, PROJECT_ERROR);
  assert.deepEqual(report.merged.cleaned, ["archon/task-done"]);
  assert.equal(exitCode(report), 1);
});
