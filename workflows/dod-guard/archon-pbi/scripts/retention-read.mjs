// Read only supported native/project and provider state. Unknown reads fail closed.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { command, text, readDirty, retainedName, branchExists } from "./retention-git.mjs";
import { worktreeBranches } from "./worktrees.mjs";
import { compareHeads, pullOf } from "./retention-provider.mjs";

const json = (cwd, executable, args) => JSON.parse(command(executable, args, { cwd }));
const archon = (cwd, args) => json(cwd, "archon", [...args, "--json"]);
const canonical = (path) => realpathSync(path);
const normal = (path) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const samePath = (a, b) => a && b && normal(a) === normal(b);

function ownerOf(root, request) {
  const run = archon(root, ["workflow", "get", request.owner]);
  if (!run.metadata?.owned_worktree?.creationId || !run.completed_at) {
    throw new Error("native run ownership incomplete");
  }
  if (run.terminal_record?.status !== "cancelled") throw new Error("terminal cancellation is not verified");
  return {
    id: run.id, status: run.status, workflow: run.workflow_name, issue: run.metadata.inputs?.issue,
    envId: run.metadata.owned_worktree.envId, creationId: run.metadata.owned_worktree.creationId,
    path: canonical(run.working_path), worktreeLive: run.leave_behind?.worktreeLive === true,
    codebaseId: run.codebase_id, completedAt: run.completed_at,
  };
}

function projectOf(root, owner, repository) {
  const listed = archon(root, ["isolation", "list"]);
  const projects = listed.projects?.filter((p) => p.codebaseId === owner.codebaseId) ?? [];
  if (listed.ok !== true || projects.length !== 1) throw new Error("native project is not uniquely verified");
  const project = projects[0];
  if (!samePath(project.path, root) || project.repositoryUrl !== `https://github.com/${repository}.git`) {
    throw new Error("native project repository/path differs");
  }
  return project;
}

function environmentOf(root, owner, repository) {
  const project = projectOf(root, owner, repository);
  const env = project.environments.filter((e) => e.id === owner.envId);
  if (env.length !== 1) throw new Error("native environment is not uniquely verified");
  return { id: env[0].id, path: canonical(env[0].workingPath), project: project.codebaseId };
}

function competesForIssue(run, issue) {
  const target = run.metadata?.inputs?.issue;
  return Number(target) === issue || (!target && /^pbi-(?:build|merge|refine)-work$/u.test(run.workflow_name));
}

function competingRun(run, owner, issue) {
  if (run.codebase_id !== owner.codebaseId) return false;
  if (samePath(run.working_path, owner.path) || run.id === owner.id) return true;
  return competesForIssue(run, issue);
}

function completeRuns(root, status) {
  const listed = archon(root, ["workflow", "runs", "--all", "--status", status, "--limit", "1000"]);
  const complete = Array.isArray(listed.runs) && listed.total === listed.runs.length;
  if (listed.scopeFallback || !complete) throw new Error("incomplete native live listing");
  return listed.runs;
}

export function liveOwner(root, owner, issue) {
  return ["running", "paused", "pending"].some((status) =>
    completeRuns(root, status).some((run) => competingRun(run, owner, issue)));
}
export function checkoutOf(root, owner, request) {
  const path = owner.path;
  const head = text(path, ["rev-parse", "HEAD"]);
  const branch = text(path, ["branch", "--show-current"]);
  const common = text(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const gitDir = text(path, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const registered = worktreeBranches(text(root, ["worktree", "list", "--porcelain"])).get(branch);
  const mainCommon = text(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const linked = !samePath(path, root) && !samePath(common, gitDir) &&
    samePath(common, mainCommon) && samePath(registered, path);
  const retained = retainedName(request.issue, owner.id, head);
  return { path, head, branch, linked, retainedExists: branchExists(root, retained), ...readDirty(path) };
}

export function readRetention(root, request) {
  const owner = ownerOf(root, request);
  const environment = environmentOf(root, owner, request.repository);
  const checkout = checkoutOf(root, owner, request);
  const pull = pullOf(root, request);
  const comparison = compareHeads(root, request, checkout.head);
  return { owner, environment, checkout, pull, comparison, live: liveOwner(root, owner, request.issue) };
}
