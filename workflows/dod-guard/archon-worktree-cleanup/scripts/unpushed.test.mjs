// The commits of a worktree's own branch that no remote has: the look the
// check command and the daily review share.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { checkWorktree, runGit } from "./cleanup.mjs";
import { remoteProject } from "./testing/launchfailed.mjs";
import { worktree } from "./testing/repos.mjs";
import { branchLoss } from "./unpushed.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const reply = (status, stdout, stderr = "") => () => ({ status, stdout, stderr });

test("a branch with no commit off the remotes has nothing to name", () => {
  assert.equal(branchLoss(reply(0, ""), "/w"), null);
  assert.equal(branchLoss(reply(0, "\n"), "/w"), null);
});

test("a branch's commits on no remote are named, five at most", () => {
  assert.equal(branchLoss(reply(0, "a1b2c3d\n"), "/w"), "its branch has 1 commit(s) on no remote (a1b2c3d)");
  const seven = ["a1", "b2", "c3", "d4", "e5", "f6", "07"].join("\r\n");
  assert.equal(
    branchLoss(reply(0, `${seven}\r\n`), "/w"),
    "its branch has 7 commit(s) on no remote (a1, b2, c3, d4, e5 and 2 more)",
  );
});

test("a branch git cannot list is not safe, and says why", () => {
  const reason = branchLoss(reply(128, "", "fatal: bad revision 'HEAD'\nmore"), "/w");
  assert.equal(reason, "git cannot list its commits: fatal: bad revision 'HEAD'");
  assert.equal(branchLoss(reply(1, "", ""), "/w"), "git cannot list its commits: exit 1");
});

// A worktree whose branch has one commit that its remote does not have.
function worktreeWithCommit(t) {
  const wt = worktree(remoteProject(t), "archon/task-ahead");
  git(wt.path, ["commit", "-q", "--allow-empty", "-m", "only here"]);
  return { ...wt, commit: git(wt.path, ["rev-parse", "--short", "HEAD"]) };
}

test("the check command says a worktree whose branch has a commit on no remote is not removable, and names it", (t) => {
  const wt = worktreeWithCommit(t);

  const answer = checkWorktree(runGit, wt);

  assert.equal(answer.removable, false);
  assert.equal(answer.reason, `its branch has 1 commit(s) on no remote (${wt.commit})`);
  assert.equal(answer.path, wt.path);
});

test("the check command run as a script answers the same, as JSON", (t) => {
  const wt = worktreeWithCommit(t);

  const script = [join(here, "cleanup.mjs"), "check", `--repo=${wt.repo}`, `--path=${wt.path}`];
  const run = spawnSync(process.execPath, script, { encoding: "utf8" });

  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    path: wt.path,
    removable: false,
    reason: `its branch has 1 commit(s) on no remote (${wt.commit})`,
  });
});

test("the check command still says a clean worktree whose commits are all on a remote is removable", (t) => {
  const wt = worktree(remoteProject(t), "archon/task-pushed");

  assert.deepEqual(checkWorktree(runGit, wt), { path: wt.path, removable: true, reason: null });

  git(wt.path, ["commit", "-q", "--allow-empty", "-m", "then pushed"]);
  git(wt.path, ["push", "-q", "origin", "HEAD:refs/heads/archon/task-pushed"]);
  assert.equal(checkWorktree(runGit, wt).removable, true);
});

test("the check command keeps the reasons it already gave, before it looks at the branch", (t) => {
  const wt = worktreeWithCommit(t);
  git(wt.path, ["worktree", "lock", "--reason", "mine", wt.path]);

  assert.deepEqual(checkWorktree(runGit, wt), { path: wt.path, removable: false, reason: "the worktree is locked" });
  const missing = checkWorktree(runGit, { repo: wt.repo, path: join(wt.path, "missing") });
  assert.match(missing.reason, /is not a worktree folder/u);
});
