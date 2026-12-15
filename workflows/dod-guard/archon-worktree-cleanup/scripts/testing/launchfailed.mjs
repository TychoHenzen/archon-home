// Fixtures the launch-failed tests share: worktrees left locked as a failed
// setup leaves them, and an Archon that answers for their runs.
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../../archon-shared/scripts/testing.mjs";
import { runGit, samePath, worktreeList } from "../cleanup.mjs";
import { project, worktree } from "./repos.mjs";

export const NOTE =
  "archon: worktree setup in progress: c34fb996-347b-463d-b656-1a50dbbd6dfb";

// A project whose superproject has a remote that holds its commits, as a real
// checkout has: git counts a commit as pushed when a remote-tracking branch
// reaches it.
export function remoteProject(t) {
  const p = project(t);
  const remote = join(p.root, "super.git");
  git(p.root, ["init", "-q", "--bare", remote]);
  git(p.repo, ["remote", "add", "origin", remote]);
  git(p.repo, ["push", "-q", "origin", "main"]);
  return p;
}

// A worktree as a run that failed during setup leaves it: built under the
// name Archon gives a run's worktree, submodules initialized, still locked.
export function left(p, run, { workflow = "pbi-refine-queue" } = {}) {
  const wt = worktree(p, `archon/task-${workflow}-${run}`);
  git(p.repo, ["worktree", "lock", "--reason", NOTE, wt.path]);
  return wt;
}

export const record = (run, status, workflow = "pbi-refine-queue") => ({
  id: `${run}-a6d7-4360-ab6a-a4d9666a9e2f`,
  workflow_name: workflow,
  status,
});

// The failed records of these runs, by the first 8 digits of their ids.
export const failed = (...runs) =>
  Object.fromEntries(runs.map((run) => [run, record(run, "failed")]));

const reply = (status, stdout, stderr = "") => ({ status, stdout, stderr });

function listProjects(repos) {
  const folder = { kind: "folder", default_cwd: "C:\\Users\\me\\.archon" };
  const registered = repos.map((cwd) => ({ kind: "repo", default_cwd: cwd }));
  return reply(0, JSON.stringify({ projects: [folder, ...registered] }));
}

// Asked without --cwd, or from another repository, a short id is not_found.
function getRun(projects, args) {
  const run = args[2];
  const at = args.indexOf("--cwd");
  const runs = at === -1 ? {} : (projects[args[at + 1]] ?? {});
  const found = runs[run];
  if (typeof found === "string") return reply(1, "", found);
  if (found) return reply(0, JSON.stringify(found));
  const missing = { ok: false, runId: run, error: "not_found" };
  return reply(1, JSON.stringify(missing));
}

// Archon's answers. `projects` maps each registered repository to its runs by
// the first 8 digits of their ids. As Archon does, `workflow get` finds such
// a run only when asked from the repository that owns it. A run missing there
// has no record, and a string is the error Archon prints for it.
export function fakeArchon(projects) {
  const calls = [];
  const archon = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "project") return listProjects(Object.keys(projects));
    return getRun(projects, args);
  };
  return { archon, calls };
}

export const isListed = (repo, path) =>
  worktreeList(runGit, repo).some((entry) => samePath(entry.path, path));
export const branches = (repo) =>
  git(repo, ["branch", "--format=%(refname:short)"]).split(/\r?\n/u);

// A submodule clone that was cut off before it checked anything out, as
// several failed setups of 2026-12-11 left theirs (CardCleaner's 270c2032
// among them): the folder holds only its .git file, and the clone has no
// commit, so its HEAD names a branch that does not exist yet.
export function cutOffClone(wt) {
  const assets = join(wt.path, "Assets");
  const gitDir = git(assets, ["rev-parse", "--absolute-git-dir"]);
  for (const name of readdirSync(assets)) {
    if (name === ".git") continue;
    rmSync(join(assets, name), { recursive: true, force: true });
  }
  rmSync(join(gitDir, "index"), { force: true });
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/never-born\n");
}
