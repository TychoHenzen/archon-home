import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { NO_READ, REPEATED } from "./checks.mjs";
import { cleanup, exitCode, readStalePass, runGit } from "./cleanup.mjs";

const NOTHING_STALE = {
  status: 0,
  stdout: "No stale worktree environments found.\n\nCleanup complete: 0 cleaned, 0 skipped, 0 failed\n",
  stderr: "",
};

// Archon 0.18's merged cleanup, printed the way it prints it, when every
// branch named failed with the error given and `cleaned` went.
const mergedArchon =
  (errors, cleaned = []) =>
  (args) => {
    if (!args.includes("--merged")) return NOTHING_STALE;
    const failures = Object.entries(errors);
    const out = cleaned.map((branch) => `  Cleaned: ${branch}`);
    out.push("", `Merged cleanup complete: ${cleaned.length} cleaned, 0 skipped, ${failures.length} failed`);
    const err = failures.map(
      ([branch, error]) => `{"level":40,"msg":"cleanup.merge_check_failed"}\n  Failed: ${branch} (${error})`,
    );
    return { status: 1, stdout: `${out.join("\n")}\n`, stderr: `${err.join("\n")}\n` };
  };

function repository(t) {
  const repo = initRepo(t, "wt-check-");
  writeFileSync(join(repo, "x.txt"), "x\n");
  commitAll(repo);
  return repo;
}

test("a merge check error on one worktree leaves the run completed, with that worktree listed as not checked", (t) => {
  const repo = repository(t);
  const root = scratch(t, "wt-check-trees-");
  const add = (branch) => {
    const path = join(root, branch.replaceAll("/", "-"));
    git(repo, ["worktree", "add", "-q", "-b", branch, path]);
    return path;
  };
  const done = add("archon/task-done");
  const unsure = add("archon/task-pbi-build-queue-3ec36f79");
  const error = "merge check failed: PR coverage check failed during ancestry inspection";
  const fake = mergedArchon({ "archon/task-pbi-build-queue-3ec36f79": error }, ["archon/task-done"]);
  const archon = (args) => {
    if (args.includes("--merged")) {
      const removed = spawnSync("git", ["-C", repo, "worktree", "remove", done], { encoding: "utf8" });
      assert.equal(removed.status, 0, removed.stderr);
    }
    return fake(args);
  };

  const report = cleanup({ includeClosed: false, archon, git: runGit, history: join(root, "check-errors.json") });

  assert.deepEqual(report.merged.cleaned, ["archon/task-done"]);
  assert.deepEqual(report.merged.unchecked, [{ branch: "archon/task-pbi-build-queue-3ec36f79", error, git: NO_READ }]);
  assert.deepEqual(report.merged.failed, []);
  assert.equal(exitCode(report), 0);
  assert.equal(existsSync(done), false);
  assert.equal(existsSync(unsure), true);
});

test("an unchecked worktree's entry shows git's own answer to the read Archon's error names", (t) => {
  const repo = repository(t);
  const present = "archon/task-pbi-build-queue-ce96f0df";
  git(repo, ["branch", present]);
  const gone = join(scratch(t, "wt-check-gone-"), "write-off");
  const showRef = (branch) =>
    `merge check failed: Failed to verify local branch '${branch}' at ${repo}: ` +
    `Command failed: git -C ${repo} show-ref --verify --quiet refs/heads/${branch}`;
  const errors = {
    [present]: showRef(present),
    "archon/task-missing": showRef("archon/task-missing"),
    "archon/task-pbi-build-queue-0ef8f474": `Command failed: git -C ${gone} worktree list --porcelain -z`,
    "archon/task-listed": `Command failed: git -C ${repo} worktree list --porcelain -z`,
    "archon/task-integration": "merge check failed: Git integration check failed",
  };

  const report = cleanup({ includeClosed: false, archon: mergedArchon(errors), git: runGit });

  const entries = Object.fromEntries(report.merged.unchecked.map((entry) => [entry.branch, entry]));
  assert.deepEqual(Object.keys(entries).sort(), Object.keys(errors).sort());
  for (const [branch, error] of Object.entries(errors)) assert.equal(entries[branch].error, error);
  assert.equal(entries[present].git, `the branch exists now: git found refs/heads/${present} in ${repo}`);
  const missing = "refs\\/heads\\/archon\\/task-missing";
  assert.match(
    entries["archon/task-missing"].git,
    new RegExp(`show-ref --verify ${missing} exited with code 128: fatal: '${missing}' - not a valid ref$`, "u"),
  );
  assert.match(
    entries["archon/task-pbi-build-queue-0ef8f474"].git,
    /worktree list --porcelain exited with code 128: fatal: cannot change to '.*write-off'/u,
  );
  assert.equal(entries["archon/task-listed"].git, `git lists the worktrees of ${repo} now`);
  assert.equal(entries["archon/task-integration"].git, NO_READ);
  assert.equal(exitCode(report), 0);
});

test("the same check error for the same branch on the next run fails that run, and a different one does not", (t) => {
  const history = join(scratch(t, "wt-history-"), "worktree-cleanup", "check-errors.json");
  const branch = "archon/task-pbi-build-queue-0ef8f474";
  const integration = "merge check failed: Git integration check failed";
  const run = (errors) => cleanup({ includeClosed: false, archon: mergedArchon(errors), git: runGit, history });

  const first = run({ [branch]: integration });
  assert.deepEqual(first.merged.unchecked, [{ branch, error: integration, git: NO_READ }]);
  assert.equal(exitCode(first), 0);

  const second = run({ [branch]: integration });
  assert.deepEqual(second.merged.unchecked, []);
  assert.deepEqual(second.merged.failed, [{ branch, error: integration, git: NO_READ, note: REPEATED }]);
  assert.equal(exitCode(second), 1);

  const third = run({ [branch]: integration });
  assert.deepEqual(third.merged.failed, [{ branch, error: integration, git: NO_READ, note: REPEATED }]);

  // Another error for the branch, or a run between that did not report it,
  // makes the error a first occurrence again.
  const other = "merge check failed: PR coverage check failed during fetch";
  const changed = run({ [branch]: other });
  assert.deepEqual(changed.merged.unchecked, [{ branch, error: other, git: NO_READ }]);
  assert.equal(exitCode(changed), 0);
  assert.equal(exitCode(run({})), 0);
  assert.equal(exitCode(run({ [branch]: other })), 0);
});

test("a check error file that cannot be saved fails the run, and the report still lists what both passes did", (t) => {
  // A file where the history's folder should be, so the save cannot make it.
  const blocker = join(scratch(t, "wt-history-blocked-"), "worktree-cleanup");
  writeFileSync(blocker, "not a folder\n");
  const history = join(blocker, "check-errors.json");
  const branch = "archon/task-pbi-build-queue-0ef8f474";
  const integration = "merge check failed: Git integration check failed";

  const report = cleanup({
    includeClosed: false,
    archon: mergedArchon({ [branch]: integration }, ["archon/task-done"]),
    git: runGit,
    history,
  });

  assert.deepEqual(report.merged.cleaned, ["archon/task-done"]);
  assert.deepEqual(report.merged.unchecked, [{ branch, error: integration, git: NO_READ }]);
  assert.equal(report.merged.failed.length, 1);
  assert.equal(report.merged.failed[0].branch, null);
  assert.ok(
    report.merged.failed[0].error.startsWith(`could not save this run's check errors to ${history} for the next run: `),
    report.merged.failed[0].error,
  );
  assert.deepEqual(report.stale.failed, []);
  assert.equal(exitCode(report), 1);
});

test("an age pass that could not list a project's worktrees lists the worktree as not checked", () => {
  const listing = "Command failed: git -C C:\\Development\\Projects\\write-off worktree list --porcelain -z";
  const pass = readStalePass({
    status: 1,
    stdout:
      "Found 1 stale worktree environment(s):\n\nCleaning: archon/task-a\n  Path: C:\\wt\\task-a\n\n" +
      "Cleanup complete: 0 cleaned, 0 skipped, 1 failed\n",
    stderr: `{"level":40,"msg":"worktree_destroy_failed"}\n  Status: Failed - ${listing}\n`,
  });
  assert.deepEqual(pass.unchecked, [{ branch: "archon/task-a", error: listing }]);
  assert.deepEqual(pass.failed, []);
});
