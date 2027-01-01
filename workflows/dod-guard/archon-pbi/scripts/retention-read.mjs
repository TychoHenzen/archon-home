// Read only supported native/project and provider state. Unknown reads fail closed.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { command, text, readDirty, retainedName, branchExists } from "./retention-git.mjs";
import { worktreeBranches } from "./worktrees.mjs";

const json = (cwd, executable, args) => JSON.parse(command(cwd, executable, args));
const gh = (cwd, args) => json(cwd, "gh", args);
const archon = (cwd, args) => json(cwd, "archon", [...args, "--json"]);
const canonical = (path) => realpathSync(path);
const normal = (path) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const samePath = (a, b) => a && b && normal(a) === normal(b);

function ownerOf(root, request) {
  const run = archon(root, ["workflow", "get", request.owner]);
  if (!run.metadata?.owned_worktree?.creationId || !run.completed_at) throw new Error("native run ownership incomplete");
  return {
    id: run.id, status: run.status, workflow: run.workflow_name, issue: run.metadata.inputs?.issue,
    envId: run.metadata.owned_worktree.envId, creationId: run.metadata.owned_worktree.creationId,
    path: canonical(run.working_path), worktreeLive: run.leave_behind?.worktreeLive === true,
    codebaseId: run.codebase_id, completedAt: run.completed_at,
  };
}

function environmentOf(root, owner, repository) {
  const listed = archon(root, ["isolation", "list"]);
  const projects = listed.projects?.filter((p) => p.codebaseId === owner.codebaseId) ?? [];
  if (listed.ok !== true || projects.length !== 1) throw new Error("native project is not uniquely verified");
  const project = projects[0];
  if (!samePath(project.path, root) || project.repositoryUrl !== `https://github.com/${repository}.git`) {
    throw new Error("native project repository/path differs");
  }
  const env = project.environments.filter((e) => e.id === owner.envId);
  if (env.length !== 1) throw new Error("native environment is not uniquely verified");
  return { id: env[0].id, path: canonical(env[0].workingPath), project: project.codebaseId };
}

function competingRun(run, owner, issue) {
  if (run.codebase_id !== owner.codebaseId) return false;
  if (samePath(run.working_path, owner.path) || run.id === owner.id) return true;
  const target = run.metadata?.inputs?.issue;
  return Number(target) === issue || (!target && /^pbi-(?:build|merge|refine)-work$/u.test(run.workflow_name));
}

export function liveOwner(root, owner, issue) {
  for (const status of ["running", "paused", "pending"]) {
    const listed = archon(root, ["workflow", "runs", "--all", "--status", status, "--limit", "1000"]);
    if (listed.scopeFallback || !Array.isArray(listed.runs) || listed.total !== listed.runs.length) throw new Error("incomplete native live listing");
    if (listed.runs.some((run) => competingRun(run, owner, issue))) return true;
  }
  return false;
}

export function checkoutOf(root, owner, request) {
  const path = owner.path;
  const head = text(path, ["rev-parse", "HEAD"]);
  const branch = text(path, ["branch", "--show-current"]);
  const common = text(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const gitDir = text(path, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const registered = worktreeBranches(text(root, ["worktree", "list", "--porcelain"])).get(branch);
  const linked = !samePath(path, root) && !samePath(common, gitDir) &&
    samePath(common, text(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"])) && samePath(registered, path);
  const retained = retainedName(request.issue, owner.id, head);
  return { path, head, branch, linked, retainedExists: branchExists(root, retained), ...readDirty(path) };
}

function pullOf(root, request) {
  const number = String(request.pull);
  const pull = gh(root, ["api", `repos/${request.repository}/pulls/${number}`]);
  const view = gh(root, ["pr", "view", number, "-R", request.repository, "--json",
    "closingIssuesReferences,headRefOid,reviews,statusCheckRollup"]);
  const required = gh(root, ["pr", "checks", number, "-R", request.repository, "--required", "--json", "name,state"]);
  const remote = gh(root, ["api", `repos/${request.repository}/git/ref/heads/${pull.head.ref}`]);
  const linked = view.closingIssuesReferences;
  const repo = gh(root, ["api", `repos/${request.repository}`]);
  const sameRepository = pull.head.repo.full_name === request.repository && pull.base.repo.full_name === request.repository;
  const green = view.headRefOid === pull.head.sha && required.length > 0 &&
    required.every((check) => check.state === "SUCCESS") && view.statusCheckRollup.every((c) => c.conclusion === "SUCCESS");
  return { open: pull.state === "open", draft: pull.draft, sameRepository, defaultBase: pull.base.ref === repo.default_branch, branch: pull.head.ref,
    head: pull.head.sha, remoteHead: remote.object.sha, issue: linked.length === 1 && `${linked[0].repository.owner.login}/${linked[0].repository.name}` === request.repository
      ? linked[0].number : null,
    unreviewed: view.reviews.length === 0, green };
}

export function readRetention(root, request) {
  const owner = ownerOf(root, request);
  const environment = environmentOf(root, owner, request.repository);
  const checkout = checkoutOf(root, owner, request);
  const pull = pullOf(root, request);
  const compare = gh(root, ["api", `repos/${request.repository}/compare/${checkout.head}...${request.head}`]);
  const comparison = { base: compare.base_commit.sha, mergeBase: compare.merge_base_commit.sha,
    descendant: ["ahead", "identical"].includes(compare.status) };
  return { owner, environment, checkout, pull, comparison, live: liveOwner(root, owner, request.issue) };
}
