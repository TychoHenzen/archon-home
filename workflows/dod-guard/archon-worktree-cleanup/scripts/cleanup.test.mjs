import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import {
  cleanup,
  deinitialize,
  exitCode,
  GIT_ATTEMPTS,
  gitEnv,
  keepReason,
  LATE,
  PASSES,
  readMergedPass,
  readReports,
  readStalePass,
  REPORTS,
  runGit,
  saveReport,
  sweep,
} from "./cleanup.mjs";
import { commitOnNoRemote, project, worktree } from "./testing/repos.mjs";

const plainRemove = (repo, path) => spawnSync("git", ["-C", repo, "worktree", "remove", path], { encoding: "utf8" });

// Archon's merged cleanup over these worktrees: a plain `git worktree remove`
// on each still on disk, printed the way Archon 0.14 prints it.
function fakeArchon(repo, worktrees) {
  const calls = [];
  const archon = (args) => {
    calls.push(args.join(" "));
    const out = ["Finding environments with branches merged into their base branch...", "", "Checking o/r...", "  Base: origin/main"];
    const err = [];
    let cleaned = 0;
    for (const { branch, path } of worktrees.filter((entry) => existsSync(entry.path))) {
      const result = plainRemove(repo, path);
      if (result.status === 0) {
        out.push(`  Cleaned: ${branch}`);
        cleaned += 1;
      } else {
        err.push(`{"level":40,"msg":"env_remove_failed"}`);
        err.push(`  Failed: ${branch} (Command failed: git -C ${repo} worktree remove ${path}\n${result.stderr.trim()}\n (exit code 128))`);
      }
    }
    const failed = err.length / 2;
    out.push("  Skipped: codex/9-open (PR is open (active review))", "");
    out.push(`Merged cleanup complete: ${cleaned} cleaned, 1 skipped, ${failed} failed`);
    return { status: failed > 0 ? 1 : 0, stdout: out.join("\n"), stderr: err.join("\n") };
  };
  return { archon, calls };
}

// Archon's age sweep over these worktrees, printed the way Archon 0.16 prints
// it: a block per worktree on stdout, a failed status on stderr. Like
// Archon, it refuses a dirty worktree before git is asked.
function fakeStaleArchon(repo, worktrees) {
  const calls = [];
  const archon = (args) => {
    calls.push(args.join(" "));
    const live = worktrees.filter((entry) => existsSync(entry.path));
    const out = [`Finding eligible worktrees inactive for ${args[3]}+ days and eligible containers created ${args[3]}+ days ago...`];
    out.push(live.length === 0 ? "No stale worktree environments found." : `Found ${live.length} stale worktree environment(s):`);
    const err = [];
    const counts = { cleaned: 0, skipped: 0, failed: 0 };
    for (const { branch, path } of live) {
      out.push("", `Cleaning: ${branch}`, `  Path: ${path}`);
      err.push('{"level":40,"msg":"worktree_destroy_failed"}');
      if (git(path, ["status", "--porcelain"]) !== "") {
        err.push(`  Status: Failed - Worktree at ${path} has uncommitted changes.`);
        counts.failed += 1;
        continue;
      }
      const result = plainRemove(repo, path);
      if (result.status === 0) {
        err.pop();
        out.push("  Status: Cleaned");
        counts.cleaned += 1;
      } else {
        err.push(`  Status: Failed - Command failed: git -C ${repo} worktree remove ${path}\n${result.stderr.trim()}\n`);
        counts.failed += 1;
      }
    }
    out.push("", `Cleanup complete: ${counts.cleaned} cleaned, ${counts.skipped} skipped, ${counts.failed} failed`);
    return { status: counts.failed > 0 ? 1 : 0, stdout: out.join("\n"), stderr: err.join("\n") };
  };
  return { archon, calls };
}

const ARCHON_0_16_STALE = {
  status: 1,
  stdout:
    "Finding eligible worktrees inactive for 14+ days and eligible containers created 14+ days ago...\n" +
    "Found 4 stale worktree environment(s):\n\n" +
    "Cleaning: archon/task-done\n  Path: C:\\Users\\me\\.archon\\worktrees\\task-done\n  Status: Cleaned\n\n" +
    "Cleaning: archon/task-sub\n  Path: C:\\Users\\me\\.archon\\worktrees\\task-sub\n\n" +
    "Cleaning: archon/task-busy\n  Path: C:\\wt\\task-busy\n  Status: Skipped \u2014 run 1234abcd is paused\n\n" +
    "Cleaning: archon/task-dirty\n  Path: C:\\wt\\task-dirty\n\n" +
    "Cleanup complete: 1 cleaned, 1 skipped, 2 failed\n\n" +
    "Container environments:\n  Removed: 0a1b2c3d\nContainer cleanup: 1 removed, 0 skipped, 1 failed\n",
  stderr:
    '{"level":40,"envId":"3110d14f","msg":"worktree_destroy_failed"}\n' +
    "  Status: Failed - Command failed: git -C C:\\Projects\\game worktree remove C:\\Users\\me\\.archon\\worktrees\\task-sub\n" +
    "fatal: working trees containing submodules cannot be moved or removed\n\n" +
    '{"level":40,"envId":"77aa01bc","msg":"worktree_destroy_failed"}\n' +
    "  Status: Failed - Worktree at C:\\wt\\task-dirty has uncommitted changes.\n" +
    "  Failed: 9f8e7d6c \u2014 docker rm failed\n",
};

const ARCHON_0_14 = {
  status: 1,
  stdout:
    "Finding environments with branches merged into their base branch...\n\nChecking https://github.com/o/game.git...\n" +
    "  Base: origin/master\n  Cleaned: archon/task-done\n\nChecking https://github.com/o/web.git...\n  Base: origin/master\n" +
    "  Skipped: codex/310-open (PR is open (active review))\n\nMerged cleanup complete: 1 cleaned, 1 skipped, 2 failed\n",
  stderr:
    '{"level":50,"envId":"3110d14f","msg":"env_remove_failed"}\n' +
    "  Failed: archon/task-a (Command failed: git -C C:\\Projects\\game worktree remove C:\\Users\\me\\.archon\\worktrees\\task-a\n" +
    "fatal: working trees containing submodules cannot be moved or removed\n (exit code 128))\n" +
    "  Failed: archon/task-b (Command failed: git -C C:\\Projects\\game worktree remove C:\\wt\\task-b\nfatal: something else\n (exit code 128))\n",
};

test("a merged pass reads Archon's own lines: cleaned, skipped, and each failure with its paths", () => {
  const pass = readMergedPass(ARCHON_0_14);
  assert.deepEqual(pass.cleaned, ["archon/task-done"]);
  assert.deepEqual(pass.skipped, [{ branch: "codex/310-open", reason: "PR is open (active review)" }]);
  assert.deepEqual(pass.refused, [
    { branch: "archon/task-a", repo: "C:\\Projects\\game", path: "C:\\Users\\me\\.archon\\worktrees\\task-a" },
  ]);
  assert.equal(pass.failed.length, 1);
  assert.equal(pass.failed[0].branch, "archon/task-b");
  assert.match(pass.failed[0].error, /fatal: something else/u);
});

test("a merged pass whose lines disagree with Archon's summary, or have none, stops the run", () => {
  assert.throws(
    () => readMergedPass({ ...ARCHON_0_14, stdout: ARCHON_0_14.stdout.replace("2 failed", "3 failed") }),
    /format changed/u,
  );
  assert.throws(() => readMergedPass({ status: 1, stdout: "boom", stderr: "" }), /no summary/u);
});

test("Archon 0.20 reads cleanup errors from structured results", () => {
  const worktree = { branchName: "archon/task-a" };
  const error = "Worktree at C:/work has uncommitted changes.";
  const output = (projects) => ({ status: 0, stdout: JSON.stringify({ ok: true, totals: { failed: 1 }, projects }), stderr: "" });
  const merged = readMergedPass(output([{ kind: "swept", result: { removed: [], skipped: [], errors: [{ ...worktree, error }] } }]));
  const stale = readStalePass(output([{
    worktrees: [{ ...worktree, outcome: "failed", reason: error }], unknownPlatform: [], containers: { errors: [] },
  }]));
  assert.deepEqual(merged.skipped, [{ branch: worktree.branchName, reason: "has uncommitted changes" }]);
  assert.deepEqual(stale, merged);
});

test("an age pass pairs each stderr failure with its block and sorts Archon's own refusals as skips", () => {
  const pass = readStalePass(ARCHON_0_16_STALE);
  assert.deepEqual(pass.cleaned, ["archon/task-done"]);
  assert.deepEqual(pass.skipped, [
    { branch: "archon/task-busy", reason: "run 1234abcd is paused" },
    { branch: "archon/task-dirty", reason: "has uncommitted changes" },
  ]);
  assert.deepEqual(pass.refused, [
    { branch: "archon/task-sub", repo: "C:\\Projects\\game", path: "C:\\Users\\me\\.archon\\worktrees\\task-sub" },
  ]);
  assert.deepEqual(pass.failed, [{ branch: "container 9f8e7d6c", error: "docker rm failed" }]);
});

test("an age pass whose blocks, failures and summary disagree, or that has no summary, stops the run", () => {
  const { stdout, stderr } = ARCHON_0_16_STALE;
  assert.throws(() => readStalePass({ ...ARCHON_0_16_STALE, stdout: stdout.replace("2 failed", "3 failed") }), /format changed/u);
  assert.throws(
    () => readStalePass({ ...ARCHON_0_16_STALE, stderr: stderr.replace(/ {2}Status: Failed - Worktree.*\n/u, "") }),
    /format changed/u,
  );
  assert.throws(
    () => readStalePass({ ...ARCHON_0_16_STALE, stdout: stdout.replace("  Status: Cleaned\n", "") }),
    /format changed/u,
  );
  assert.throws(() => readStalePass({ status: 1, stdout: "boom", stderr: "" }), /no summary/u);
  const none = readStalePass({
    status: 0,
    stdout: "No stale worktree environments found.\n\nCleanup complete: 0 cleaned, 0 skipped, 0 failed\n",
    stderr: "",
  });
  assert.deepEqual(none, { cleaned: [], skipped: [], refused: [], unchecked: [], orphans: [], failed: [] });
});

test("a clean merged worktree with clean submodules can go", (t) => {
  const p = project(t);
  const wt = worktree(p, "done");
  assert.equal(keepReason(runGit, wt), null);
});

test("a worktree keeps when removing it would lose work", (t) => {
  const p = project(t);
  const dirtySub = worktree(p, "dirty-sub");
  writeFileSync(join(dirtySub.path, "Assets", "a.txt"), "changed\n");
  // The superproject's own status already reports a dirty submodule.
  assert.equal(keepReason(runGit, dirtySub), "uncommitted changes (M Assets)");

  const unpushed = worktree(p, "unpushed");
  commitOnNoRemote(unpushed);
  assert.match(keepReason(runGit, unpushed), /submodule Assets has 1 commit\(s\) on no remote/u);

  const stashed = worktree(p, "stashed");
  writeFileSync(join(stashed.path, "Assets", "a.txt"), "stash me\n");
  git(join(stashed.path, "Assets"), ["stash", "-q"]);
  assert.match(keepReason(runGit, stashed), /submodule Assets has a stash/u);

  const dirty = worktree(p, "dirty");
  writeFileSync(join(dirty.path, "new.txt"), "n\n");
  assert.match(keepReason(runGit, dirty), /uncommitted changes \(\?\? new\.txt\)/u);

  const locked = worktree(p, "locked");
  git(p.repo, ["worktree", "lock", locked.path]);
  assert.equal(keepReason(runGit, locked), "the worktree is locked");

  assert.match(keepReason(runGit, { repo: p.repo, path: p.repo }), /not a linked worktree/u);
  assert.match(keepReason(runGit, { repo: p.repo, path: join(p.root, "gone") }), /not a worktree folder/u);
});

test("deinitializing lets a plain remove succeed and leaves the main checkout's submodule", (t) => {
  const p = project(t);
  const wt = worktree(p, "done");
  assert.match(plainRemove(p.repo, wt.path).stderr, /containing submodules/u);
  deinitialize(runGit, wt);
  assert.deepEqual(readdirSync(join(wt.path, "Assets")), []);
  assert.equal(plainRemove(p.repo, wt.path).status, 0);
  assert.equal(existsSync(wt.path), false);
  assert.equal(git(join(p.repo, "Assets"), ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(p.repo, "Assets", "a.txt")), true);
});

test("a merged sweep removes what is safe, keeps what is not, and says why", (t) => {
  const p = project(t);
  const done = worktree(p, "archon/task-done");
  const unpushed = worktree(p, "archon/task-unpushed");
  commitOnNoRemote(unpushed);
  const { archon, calls } = fakeArchon(p.repo, [done, unpushed]);

  const report = sweep(PASSES.merged, { includeClosed: true }, { archon, git: runGit });

  assert.deepEqual(calls, ["isolation cleanup --merged --include-closed --json", "isolation cleanup --merged --include-closed --json"]);
  assert.deepEqual(report.cleaned, ["archon/task-done"]);
  assert.deepEqual(report.deinitialized, [{ branch: "archon/task-done", path: done.path }]);
  assert.equal(report.kept.length, 1);
  assert.equal(report.kept[0].branch, "archon/task-unpushed");
  assert.match(report.kept[0].reason, /on no remote/u);
  assert.deepEqual(report.failed, []);
  assert.equal(existsSync(done.path), false);
  assert.equal(existsSync(join(unpushed.path, "Assets", "b.txt")), true);
});

test("a worktree git first refuses on the second pass is left for the next run, not failed", (t) => {
  const p = project(t);
  const done = worktree(p, "archon/task-done");
  const late = worktree(p, "archon/task-late");
  // Archon skips `late` on the first pass (its run had not ended) and tries it on the second.
  const first = fakeArchon(p.repo, [done]);
  const second = fakeArchon(p.repo, [done, late]);
  let pass = 0;
  const archon = (args) => (pass++ === 0 ? first : second).archon(args);

  const report = sweep(PASSES.merged, { includeClosed: false }, { archon, git: runGit });

  assert.deepEqual(report.cleaned, ["archon/task-done"]);
  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.skipped.at(-1), { branch: "archon/task-late", reason: LATE });
  assert.equal(existsSync(join(late.path, "Assets", "a.txt")), true);
});

test("an age sweep removes an idle worktree git refused for its submodules and skips a dirty one", (t) => {
  const p = project(t);
  const idle = worktree(p, "archon/task-idle");
  const dirty = worktree(p, "archon/task-dirty");
  writeFileSync(join(dirty.path, "new.txt"), "n\n");
  const { archon, calls } = fakeStaleArchon(p.repo, [idle, dirty]);

  const report = sweep(PASSES.stale, { staleDays: 14 }, { archon, git: runGit });

  assert.deepEqual(calls, ["isolation cleanup --days 14 --json", "isolation cleanup --days 14 --json"]);
  assert.deepEqual(report.cleaned, ["archon/task-idle"]);
  assert.deepEqual(report.deinitialized, [{ branch: "archon/task-idle", path: idle.path }]);
  assert.deepEqual(report.kept, []);
  assert.deepEqual(report.skipped, [{ branch: "archon/task-dirty", reason: "has uncommitted changes" }]);
  assert.deepEqual(report.failed, []);
  assert.equal(existsSync(idle.path), false);
  assert.equal(existsSync(join(dirty.path, "new.txt")), true);
  assert.equal(existsSync(join(dirty.path, "Assets", "a.txt")), true);
});

test("a second pass that cannot be read still reports the worktrees already deinitialized", (t) => {
  const p = project(t);
  const done = worktree(p, "archon/task-done");
  const fake = fakeArchon(p.repo, [done]);
  let call = 0;
  const archon = (args) => {
    call += 1;
    return call === 1 ? fake.archon(args) : { status: 1, stdout: "something new\n", stderr: "" };
  };

  const report = sweep(PASSES.merged, { includeClosed: false }, { archon, git: runGit });

  assert.deepEqual(report.deinitialized, [{ branch: "archon/task-done", path: done.path }]);
  assert.deepEqual(report.cleaned, []);
  assert.equal(report.failed.length, 1);
  assert.equal(report.failed[0].branch, null);
  assert.match(report.failed[0].error, /no summary/u);
  assert.equal(plainRemove(p.repo, done.path).status, 0);
});

test("cleanup runs the merged pass and then the age pass, and one that cannot be read does not stop the other", () => {
  const calls = [];
  const archon = (args) => {
    calls.push(args.join(" "));
    return args.includes("--merged")
      ? { status: 1, stdout: "something new\n", stderr: "" }
      : { status: 0, stdout: "No stale worktree environments found.\n\nCleanup complete: 0 cleaned, 0 skipped, 0 failed\n", stderr: "" };
  };
  const report = cleanup({ includeClosed: false, staleDays: 21, archon, git: runGit });
  assert.deepEqual(calls, ["isolation cleanup --merged --json", "isolation cleanup --days 21 --json"]);
  assert.equal(report.merged.failed.length, 1);
  assert.match(report.merged.failed[0].error, /no summary/u);
  assert.deepEqual(report.stale, {
    cleaned: [],
    deinitialized: [],
    kept: [],
    skipped: [],
    unchecked: [],
    orphans: [],
    failed: [],
  });
});

test("the git environment adds core.longpaths after the config entries already set", () => {
  const env = gitEnv({ PATH: "p", GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "1" });
  assert.equal(env.GIT_CONFIG_COUNT, "3");
  assert.equal(env.GIT_CONFIG_KEY_2, "core.longpaths");
  assert.equal(env.GIT_CONFIG_VALUE_2, "true");
  assert.equal(env.GIT_CONFIG_KEY_0, "a.b");
  assert.equal(env.PATH, "p");
  assert.equal(gitEnv({}).GIT_CONFIG_KEY_0, "core.longpaths");
});

// Godot writes its shader cache under .godot/, which a project ignores and
// `git worktree remove` deletes, and its paths pass Windows' 260 characters.
test(
  "a remove under the script's git environment deletes paths past 260 characters",
  { skip: process.platform !== "win32" && "only Windows limits path length" },
  (t) => {
    const root = scratch(t, "wt-long-");
    const repo = join(root, "super");
    mkdirSync(repo);
    git(repo, ["init", "-q", "-b", "main"]);
    writeFileSync(join(repo, ".gitignore"), ".godot/\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "init"]);
    const deepWorktree = (name) => {
      const path = join(root, name);
      git(repo, ["worktree", "add", "-q", "--detach", path]);
      let deep = join(path, ".godot", "shader_cache");
      while (deep.length < 300) deep = join(deep, "d".repeat(40));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, "x.vulkan.cache"), "x");
      return path;
    };

    // The control reads no global or system config, so it shows git without
    // the setting even where the user's global config sets it. Passing
    // `-c core.longpaths=false` alone did not bring the refusal back.
    const empty = join(root, "empty.gitconfig");
    writeFileSync(empty, "");
    const plain = deepWorktree("plain");
    const refused = spawnSync("git", ["-C", repo, "worktree", "remove", plain], {
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: "1" },
    });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /Filename too long/u);
    assert.equal(existsSync(plain), true);

    const longpaths = deepWorktree("longpaths");
    assert.equal(runGit(repo, ["worktree", "remove", longpaths]).status, 0);
    assert.equal(existsSync(longpaths), false);
  },
);

test("with nothing to deinitialize, Archon runs once and its own failures stay failures", () => {
  const calls = [];
  const archon = (args) => {
    calls.push(args.join(" "));
    return {
      status: 1,
      stdout: "Merged cleanup complete: 0 cleaned, 0 skipped, 1 failed\n",
      stderr: "  Failed: archon/x (Command failed: gh pr view\nnetwork down)\n",
    };
  };
  const report = sweep(PASSES.merged, { includeClosed: false }, { archon, git: runGit });
  assert.deepEqual(calls, ["isolation cleanup --merged --json"]);
  // The last ")" closes Archon's `Failed: <branch> (<error>)`, so it is not kept.
  assert.deepEqual(report.failed, [{ branch: "archon/x", error: "Command failed: gh pr view\nnetwork down" }]);
});

const NOTHING_STALE = {
  status: 0,
  stdout: "No stale worktree environments found.\n\nCleanup complete: 0 cleaned, 0 skipped, 0 failed\n",
  stderr: "",
};
const ORPHAN_PATH = "C:\\Users\\me\\.archon\\workspaces\\o\\r\\worktrees\\task-pbi-merge-queue-9049bb55";
const ORPHAN_ERROR =
  // The wording of a recorded run, which repeats its first clause.
  `Cannot verify worktree ownership at ${ORPHAN_PATH}: Cannot verify worktree ownership at ${ORPHAN_PATH}: ENOENT: no such file or directory, open '${ORPHAN_PATH}\\.git'`;
const ORPHAN_ENTRY = {
  branch: "archon/task-pbi-merge-queue-9049bb55",
  path: ORPHAN_PATH,
  reason: "the folder has no .git entry, so it is no worktree any more",
};

test("a folder whose .git entry is gone is reported as an orphan by either pass, and the run passes", () => {
  const archon = (args) =>
    args.includes("--merged")
      ? {
          status: 1,
          stdout: "Merged cleanup complete: 0 cleaned, 0 skipped, 1 failed\n",
          stderr: `{"level":50,"msg":"env_remove_failed"}\n  Failed: archon/task-pbi-merge-queue-9049bb55 (${ORPHAN_ERROR})\n`,
        }
      : {
          status: 1,
          stdout:
            "Found 1 stale worktree environment(s):\n\n" +
            `Cleaning: archon/task-pbi-merge-queue-9049bb55\n  Path: ${ORPHAN_PATH}\n\n` +
            "Cleanup complete: 0 cleaned, 0 skipped, 1 failed\n",
          stderr: `{"level":40,"msg":"worktree_destroy_failed"}\n  Status: Failed - ${ORPHAN_ERROR}\n`,
        };
  const report = cleanup({ includeClosed: false, archon, git: runGit });
  assert.deepEqual(report.merged.orphans, [ORPHAN_ENTRY]);
  assert.deepEqual(report.stale.orphans, [ORPHAN_ENTRY]);
  assert.deepEqual(report.merged.failed, []);
  assert.deepEqual(report.stale.failed, []);
  assert.equal(exitCode(report), 0);
});

test("an ownership check that failed for another reason, or any other Archon failure, still fails the run", () => {
  const failing = (error) => (args) =>
    args.includes("--merged")
      ? { status: 1, stdout: "Merged cleanup complete: 0 cleaned, 0 skipped, 1 failed\n", stderr: `  Failed: archon/x (${error})\n` }
      : NOTHING_STALE;
  const denied = ORPHAN_ERROR.replace("ENOENT: no such file or directory", "EPERM: operation not permitted");
  // A missing file deeper in the folder, or in another folder, is not a missing .git entry.
  const deeper = ORPHAN_ERROR.replace("\\.git'", "\\.git\\HEAD'");
  const elsewhere = ORPHAN_ERROR.replace(`open '${ORPHAN_PATH}`, "open 'C:\\repo");
  for (const error of [denied, deeper, elsewhere, "Command failed: gh pr view\nnetwork down"]) {
    const report = cleanup({ includeClosed: false, archon: failing(error), git: runGit });
    assert.deepEqual(report.merged.orphans, []);
    assert.equal(report.merged.failed.length, 1);
    assert.equal(report.merged.failed[0].branch, "archon/x");
    assert.equal(exitCode(report), 1);
  }
  const unread = cleanup({ includeClosed: false, archon: () => ({ status: 1, stdout: "boom", stderr: "" }), git: runGit });
  assert.equal(exitCode(unread), 1);
});

const CONFIG_DENIED = {
  status: 128,
  stdout: "",
  stderr:
    "warning: unable to access 'C:/Users/me/.gitconfig': Permission denied\n" +
    "fatal: unknown error occurred while reading the configuration files\n",
};

// A git that answers from `results` in turn, and the pauses taken between.
function fakeGit(results) {
  const seen = { spawns: 0, pauses: [] };
  const options = {
    spawn: () => results[Math.min(seen.spawns++, results.length - 1)],
    sleep: (ms) => seen.pauses.push(ms),
  };
  return { seen, git: (cwd, args) => runGit(cwd, args, options) };
}

test("a git that could not open the global config runs again and succeeds on the second attempt", () => {
  const { seen, git: retried } = fakeGit([CONFIG_DENIED, { status: 0, stdout: "ok\n", stderr: "" }]);
  assert.deepEqual(retried("C:/repo", ["status"]), { status: 0, stdout: "ok\n", stderr: "" });
  assert.equal(seen.spawns, 2);
  assert.equal(seen.pauses.length, 1);
});

test("a git that cannot open the global config three times in a row fails, and fails the run", (t) => {
  const { seen, git: denied } = fakeGit([CONFIG_DENIED]);
  assert.equal(denied("C:/repo", ["status"]).status, 128);
  assert.equal(seen.spawns, GIT_ATTEMPTS);
  assert.equal(seen.pauses.length, GIT_ATTEMPTS - 1);

  const path = scratch(t, "wt-denied-");
  const archon = (args) =>
    args.includes("--merged")
      ? {
          status: 1,
          stdout: "Merged cleanup complete: 0 cleaned, 0 skipped, 1 failed\n",
          stderr:
            `  Failed: archon/x (Command failed: git -C ${path} worktree remove ${path}\n` +
            "fatal: working trees containing submodules cannot be moved or removed\n (exit code 128))\n",
        }
      : NOTHING_STALE;
  const report = cleanup({ includeClosed: false, archon, git: denied });
  assert.equal(report.merged.failed.length, 1);
  assert.match(report.merged.failed[0].error, /\.gitconfig': Permission denied/u);
  assert.equal(exitCode(report), 1);
});

test("a git that fails for any other reason runs once", () => {
  const other = { status: 128, stdout: "", stderr: "fatal: not a git repository\n" };
  const { seen, git: failing } = fakeGit([other]);
  assert.deepEqual(failing("C:/repo", ["status"]), other);
  assert.equal(seen.spawns, 1);
  assert.deepEqual(seen.pauses, []);
});

test("the run's result holds each node's saved report, and null for a node that saved none", (t) => {
  const dir = join(scratch(t, "wt-report-"), "worktree-cleanup");
  const none = { worktrees: null, launchFailed: null, runs: null, safeDirectories: null };
  assert.deepEqual(readReports(dir), none);
  saveReport(dir, REPORTS.runs, { removed: [], bytes: 0 });
  assert.deepEqual(readReports(dir), { ...none, runs: { removed: [], bytes: 0 } });
  const pass = { removed: [], kept: [], failed: [] };
  saveReport(dir, REPORTS.launchFailed, pass);
  const runs = { removed: [], bytes: 0 };
  assert.deepEqual(readReports(dir), { ...none, launchFailed: pass, runs });
});
