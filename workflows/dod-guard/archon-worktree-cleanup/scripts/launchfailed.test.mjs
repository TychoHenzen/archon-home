import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { keepReason, runGit, samePath, worktreeList } from "./cleanup.mjs";
import { registeredRepos, removeLeftBehind, runOf, SETUP_LOCK } from "./launchfailed.mjs";
import { commitOnNoRemote, project, worktree } from "./testing/repos.mjs";

const NOTE = "archon: worktree setup in progress: c34fb996-347b-463d-b656-1a50dbbd6dfb";

// The project's superproject gets a remote that holds its commits, as a real
// checkout has: git counts a commit as pushed when a remote-tracking branch
// reaches it.
function withRemote(p) {
  const remote = join(p.root, "super.git");
  git(p.root, ["init", "-q", "--bare", remote]);
  git(p.repo, ["remote", "add", "origin", remote]);
  git(p.repo, ["push", "-q", "origin", "main"]);
  return p;
}

// A worktree as a run that failed during setup leaves it: built under the
// name Archon gives a run's worktree, submodules initialized, still locked.
function left(p, run, { workflow = "pbi-refine-queue", note = NOTE } = {}) {
  const wt = worktree(p, `archon/task-${workflow}-${run}`);
  git(p.repo, ["worktree", "lock", "--reason", note, wt.path]);
  return wt;
}

const record = (run, status, workflow = "pbi-refine-queue") => ({
  id: `${run}-a6d7-4360-ab6a-a4d9666a9e2f`,
  workflow_name: workflow,
  status,
});

// Archon's answers: the registered projects, and the runs `workflow get`
// finds by the first 8 digits of an id. A run missing from `runs` has no
// record, and a string is the error Archon prints for it.
function fakeArchon({ repos, runs = {} }) {
  const calls = [];
  const archon = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "project") {
      const projects = [{ kind: "folder", default_cwd: "C:\\Users\\me\\.archon" }, ...repos.map((cwd) => ({ kind: "repo", default_cwd: cwd }))];
      return { status: 0, stdout: JSON.stringify({ projects }), stderr: "" };
    }
    const found = runs[args[2]];
    if (typeof found === "string") return { status: 1, stdout: "", stderr: found };
    if (!found) return { status: 1, stdout: JSON.stringify({ ok: false, runId: args[2], error: "not_found" }), stderr: "" };
    return { status: 0, stdout: JSON.stringify(found), stderr: "" };
  };
  return { archon, calls };
}

const listed = (repo) => worktreeList(runGit, repo).map(({ path }) => path);
const isListed = (repo, path) => listed(repo).some((entry) => samePath(entry, path));
const branches = (repo) => git(repo, ["branch", "--format=%(refname:short)"]).split(/\r?\n/u);

// E1
test("a locked worktree of a failed run, with nothing to lose, is removed with its branch and reported as removed", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "f7e3d957");
  const { archon } = fakeArchon({ repos: [p.repo], runs: { f7e3d957: record("f7e3d957", "failed") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.equal(report.removed.length, 1);
  assert.equal(report.removed[0].branch, "archon/task-pbi-refine-queue-f7e3d957");
  assert.equal(report.removed[0].ended, "failed");
  assert.equal(report.removed[0].run, "f7e3d957-a6d7-4360-ab6a-a4d9666a9e2f");
  assert.equal(report.removed[0].branchDeleted, true);
  assert.deepEqual(report.kept, []);
  assert.deepEqual(report.failed, []);
  assert.equal(existsSync(wt.path), false);
  assert.equal(isListed(p.repo, wt.path), false);
  assert.equal(branches(p.repo).includes(wt.branch), false);
  assert.equal(existsSync(join(p.repo, "Assets", "a.txt")), true);
});

// E2
test("a locked worktree of a failed run that holds uncommitted changes stays, and the report says so", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "35f750af");
  writeFileSync(join(wt.path, "x.txt"), "changed\n");
  const { archon } = fakeArchon({ repos: [p.repo], runs: { "35f750af": record("35f750af", "failed") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.equal(report.kept.length, 1);
  assert.equal(report.kept[0].branch, "archon/task-pbi-refine-queue-35f750af");
  assert.match(report.kept[0].reason, /uncommitted changes \(M x\.txt\)/u);
  assert.equal(existsSync(join(wt.path, "x.txt")), true);
  assert.equal(git(wt.path, ["diff", "--stat"]).includes("x.txt"), true);
  assert.equal(isListed(p.repo, wt.path), true);
  assert.equal(branches(p.repo).includes(wt.branch), true);
});

// A submodule clone that was cut off before it checked anything out, as several
// failed setups of 2026-12-11 left theirs (CardCleaner's 270c2032 among them):
// the folder holds only its .git file, and the clone has no commit, so its HEAD
// names a branch that does not exist yet.
function cutOffClone(wt) {
  const assets = join(wt.path, "Assets");
  const gitDir = git(assets, ["rev-parse", "--absolute-git-dir"]);
  for (const name of readdirSync(assets)) {
    if (name !== ".git") rmSync(join(assets, name), { recursive: true, force: true });
  }
  rmSync(join(gitDir, "index"), { force: true });
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/never-born\n");
}

test("a worktree whose submodule clone was cut off before its first commit has nothing to lose and goes", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "13131313");
  cutOffClone(wt);
  const { archon } = fakeArchon({ repos: [p.repo], runs: { 13131313: record("13131313", "failed") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.kept, []);
  assert.equal(report.removed.length, 1);
  assert.equal(existsSync(wt.path), false);
});

test("a worktree that a live run holds is never removed", (t) => {
  const p = withRemote(project(t));
  const live = ["running", "pending", "paused"].map((status, i) => {
    const run = `1111111${i}`;
    return { status, run, wt: left(p, run), record: record(run, status) };
  });
  const { archon } = fakeArchon({ repos: [p.repo], runs: Object.fromEntries(live.map((one) => [one.run, one.record])) });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.deepEqual(
    report.kept.map(({ reason }) => reason),
    live.map((one) => `run ${one.record.id} is ${one.status}`),
  );
  for (const { wt } of live) assert.equal(existsSync(join(wt.path, "Assets", "a.txt")), true);
});

test("a worktree with a submodule commit on no remote is never removed", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "33333333");
  commitOnNoRemote(wt);
  const { archon } = fakeArchon({ repos: [p.repo], runs: { 33333333: record("33333333", "failed") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.equal(report.kept.length, 1);
  assert.match(report.kept[0].reason, /submodule Assets has 1 commit\(s\) on no remote/u);
  assert.equal(existsSync(join(wt.path, "Assets", "b.txt")), true);
});

test("a worktree whose own commit is on no remote is never removed", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "44444444");
  writeFileSync(join(wt.path, "y.txt"), "y\n");
  git(wt.path, ["add", "y.txt"]);
  git(wt.path, ["commit", "-q", "-m", "only here"]);
  const { archon } = fakeArchon({ repos: [p.repo], runs: { 44444444: record("44444444", "failed") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.equal(report.kept[0].reason, "its branch has 1 commit(s) on no remote");
  assert.equal(existsSync(wt.path), true);
});

test("a cancelled run, and a run Archon has no record of, count as left behind", (t) => {
  const p = withRemote(project(t));
  const cancelled = left(p, "55555555");
  const unknown = left(p, "66666666");
  const { archon } = fakeArchon({ repos: [p.repo], runs: { 55555555: record("55555555", "cancelled") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(
    report.removed.map(({ branch, ended }) => [branch, ended]),
    [
      [cancelled.branch, "cancelled"],
      [unknown.branch, "no record"],
    ],
  );
  assert.equal(existsSync(cancelled.path) || existsSync(unknown.path), false);
});

test("what Archon cannot say about a run keeps its worktree, with the reason", (t) => {
  const p = withRemote(project(t));
  const finished = left(p, "77777777");
  const broken = left(p, "88888888");
  const other = left(p, "99999999", { workflow: "pbi-merge-queue" });
  const unnamed = worktree(p, "archon/scratch-fix");
  git(p.repo, ["worktree", "lock", "--reason", NOTE, unnamed.path]);
  const runs = {
    77777777: record("77777777", "completed"),
    88888888: "database is locked",
    99999999: record("99999999", "failed", "pbi-refine-queue"),
  };
  const { archon } = fakeArchon({ repos: [p.repo], runs });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.deepEqual(report.failed, []);
  const reasons = Object.fromEntries(report.kept.map(({ branch, reason }) => [branch, reason]));
  assert.match(reasons[finished.branch], /is completed, which is neither ended nor live/u);
  assert.match(reasons[broken.branch], /could not say what became of run 88888888: .*database is locked/u);
  assert.match(reasons[other.branch], /is a pbi-refine-queue run, not pbi-merge-queue/u);
  assert.match(reasons[unnamed.branch], /does not name a run/u);
  for (const { path } of [finished, broken, other, unnamed]) assert.equal(existsSync(path), true);
});

test("only the lock Archon sets while it builds a worktree counts; another lock, and the main checkout, are left alone", (t) => {
  const p = withRemote(project(t));
  const mine = worktree(p, "archon/task-pbi-refine-queue-aaaaaaaa");
  git(p.repo, ["worktree", "lock", "--reason", "keep this one, it is mine", mine.path]);
  const bare = worktree(p, "archon/task-pbi-refine-queue-bbbbbbbb");
  git(p.repo, ["worktree", "lock", bare.path]);
  const free = worktree(p, "archon/task-pbi-refine-queue-cccccccc");
  const runs = {};
  for (const run of ["aaaaaaaa", "bbbbbbbb", "cccccccc"]) runs[run] = record(run, "failed");
  const { archon, calls } = fakeArchon({ repos: [p.repo], runs });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report, { removed: [], kept: [], failed: [] });
  assert.deepEqual(calls, ["project list --json"]);
  for (const { path } of [mine, bare, free]) assert.equal(existsSync(path), true);
  assert.equal(existsSync(join(p.repo, "Assets", "a.txt")), true);
});

test("a branch that is not the one Archon made for the worktree stays when the worktree goes", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "dddddddd");
  git(wt.path, ["checkout", "-q", "-b", "codex/9-someone-elses"]);
  const { archon } = fakeArchon({ repos: [p.repo], runs: { dddddddd: record("dddddddd", "failed") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.equal(report.removed[0].branch, "codex/9-someone-elses");
  assert.equal(report.removed[0].branchDeleted, false);
  assert.deepEqual(report.failed, []);
  assert.equal(existsSync(wt.path), false);
  assert.equal(branches(p.repo).includes("codex/9-someone-elses"), true);
});

test("a repository git cannot read fails the report, and the other repositories are still handled", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "eeeeeeee");
  const missing = join(scratch(t, "wt-missing-"), "gone");
  const { archon } = fakeArchon({ repos: [missing, p.repo], runs: { eeeeeeee: record("eeeeeeee", "failed") } });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.equal(report.failed.length, 1);
  assert.equal(report.failed[0].path, missing);
  assert.equal(report.removed.length, 1);
  assert.equal(existsSync(wt.path), false);
});

test("a removal git refuses fails the report and the worktree stays", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "ffffffff");
  const { archon } = fakeArchon({ repos: [p.repo], runs: { ffffffff: record("ffffffff", "failed") } });
  const refusing = (cwd, args) =>
    args[0] === "worktree" && args[1] === "remove" ? { status: 128, stdout: "", stderr: "fatal: Permission denied\n" } : runGit(cwd, args);

  const report = removeLeftBehind({ archon, git: refusing });

  assert.deepEqual(report.removed, []);
  assert.equal(report.failed.length, 1);
  assert.match(report.failed[0].error, /git worktree remove failed: fatal: Permission denied/u);
  assert.equal(existsSync(wt.path), true);
});

test("a locked worktree is kept by keepReason unless the caller accepts the lock's reason", (t) => {
  const p = withRemote(project(t));
  const wt = left(p, "12121212");
  assert.equal(keepReason(runGit, wt), "the worktree is locked");
  assert.equal(keepReason(runGit, wt, { lockAllowed: (note) => SETUP_LOCK.test(note) }), null);
  assert.equal(keepReason(runGit, wt, { lockAllowed: (note) => note === "another note" }), "the worktree is locked");
});

test("the registered repositories are the projects of kind repo, and a run is found by its id's first digits", () => {
  const { archon } = fakeArchon({ repos: ["C:\\Development\\Projects\\game"], runs: { f7e3d957: record("f7e3d957", "failed") } });
  assert.deepEqual(registeredRepos(archon), ["C:\\Development\\Projects\\game"]);
  assert.deepEqual(runOf(archon, "f7e3d957"), {
    id: "f7e3d957-a6d7-4360-ab6a-a4d9666a9e2f",
    status: "failed",
    workflow: "pbi-refine-queue",
  });
  assert.deepEqual(runOf(archon, "00000000"), { none: true });
  assert.match(runOf(() => ({ status: 0, stdout: JSON.stringify(record("deadbeef", "failed")), stderr: "" }), "f7e3d957").unknown, /no run that starts with f7e3d957/u);
});
