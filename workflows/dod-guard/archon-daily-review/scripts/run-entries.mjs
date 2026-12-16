// What the digest says about each run that failed or is still open: why it
// failed, why nobody would resume it, which failures share a cause, and what
// abandoning its worktree would lose.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { isWorker, setupError } from "../../archon-shared/scripts/worker.mjs";
import { keepReason, samePath } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { clip } from "./decisions.mjs";
import { bindingOf, depth, holdsNoRoot, issueOf } from "./run-nodes.mjs";
import { supersededBy } from "./supersede.mjs";

export const HOUR_MS = 3_600_000;

// The deepest failed node names the cause: a parent node fails because a
// node inside it did. A run with no failed node has its own error name the
// cause. Archon fails such a run either while it is still preparing it,
// before any node started (a base branch it could not read), or after its
// nodes ran (an executor that exited without finalizing the run), so
// nodeStarted says which.
// ASSUMPTION: the listing's metadata.error is the run record's error, the
// text `archon workflow get` shows as terminal_record.error. In Archon 0.18
// every failed run carries it, those with no failed node too, so collect
// needs no second read per run.
// ASSUMPTION: a node past pending, skipped ones too, means Archon was
// already running the run's nodes. A run failed while being prepared lists
// no nodes at all in Archon 0.18.
export function failureOf(run) {
  const nodes = run.nodes ?? [];
  const nodeStarted = nodes.some(({ state }) => state !== "pending");
  const failed = nodes.filter(({ state }) => state === "failed");
  const node = failed.reduce((best, next) => (best && depth(best.nodeId) >= depth(next.nodeId) ? best : next), null);
  if (node) return { node: node.nodeId, error: clip(node.error ?? node.outputPreview, 600), nodeStarted };
  return { node: null, error: clip(run.metadata?.error, 600), nodeStarted };
}

// A worker run that Archon failed while it built the worker's worktree, in
// one of the two ways that give up a tick (worker.mjs). The tick that started
// it ended completed and says so, and no node of the worker ran, so the owner
// has nothing to fix: it is a setup skip, not a failure.
export const gaveUpForWorktree = (run) =>
  run.status === "failed" &&
  isWorker(run.workflow_name) &&
  !failureOf(run).nodeStarted &&
  setupError(run.metadata?.error) !== "";

// Why nobody would resume this failed run, or null when someone might. Each
// kind is a fact apply can check again before it abandons the run.
export function staleOf(run, { runs, bindings, installed, issueState }) {
  const later = supersededBy(run, runs);
  if (later) {
    const reason = `a later run on the same work completed (${later})`;
    return { kind: "superseded", reason };
  }
  if (issueState?.state === "closed") {
    const reason = `its issue #${issueState.number} is closed`;
    return { kind: "issue-closed", reason };
  }
  const binding = bindingOf(run);
  if (binding && holdsNoRoot(run) && !bindings.includes(binding)) {
    const reason = `the binding that started it, ${binding}, no longer exists`;
    return { kind: "binding-removed", reason };
  }
  if (!installed.includes(run.workflow_name)) {
    const reason = `its workflow ${run.workflow_name} is no longer installed`;
    return { kind: "workflow-removed", reason };
  }
  return null;
}

// Failures that share a node and an error, numbers and ids aside, so a
// workflow bug that failed many runs shows as one line. A run with no failed
// node shares "before any node" or "after its nodes started" in place of a
// node, by whether any of its nodes started.
const placeOf = ({ node, nodeStarted }) => {
  if (node) return node.split(".").at(-1);
  return nodeStarted ? "after its nodes started" : "before any node";
};

export function failureGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const leaf = placeOf(entry);
    const first = entry.error.split("\n")[0].replace(/[0-9a-f]{7,}|\d+/gu, "#").slice(0, 120);
    const signature = `${entry.workflow} ${leaf}: ${first}`;
    const group = groups.get(signature) ?? { signature, runs: [], example: entry.error };
    if (!group.runs.includes(entry.id)) group.runs.push(entry.id);
    groups.set(signature, group);
  }
  return [...groups.values()].sort((a, b) => b.runs.length - a.runs.length);
}

export function runEntry(run, now, repositoryOfRun) {
  return {
    id: run.id,
    workflow: run.workflow_name,
    binding: bindingOf(run),
    status: run.status,
    project: repositoryOfRun(run),
    issue: issueOf(run),
    startedAt: run.started_at,
    ageHours: Math.round((now - Date.parse(run.started_at)) / HOUR_MS),
    ...failureOf(run),
    workingPath: run.working_path ?? null,
  };
}

// Why the worktree's own branch holds work no remote has, or null. The
// cleanup's checks skip this, since it only meets merged branches; a failed
// run's branch may hold commits nobody pushed. The stash is shared by every
// worktree of a repository, so any stash keeps the worktree.
function branchLoss(git, path) {
  const unpushed = git(path, ["rev-list", "HEAD", "--not", "--remotes"]);
  if (unpushed.status !== 0) return `git cannot list its commits: ${replyLine(unpushed)}`;
  const count = unpushed.stdout.split("\n").filter((line) => line.trim() !== "").length;
  if (count > 0) return `its branch has ${count} commit(s) on no remote`;
  const stash = git(path, ["stash", "list"]);
  if (stash.status !== 0 || stash.stdout.trim() !== "") return "the repository has a stash";
  return null;
}

// What abandoning the run would leave behind. A run in a main checkout owns
// nothing there; a run worktree must lose nothing: the worktree cleanup's
// checks, and no commit or stash only this machine has.
export function worktreeState(git, path) {
  if (!path) return { kind: "none", keep: null };
  if (!existsSync(path)) return { kind: "gone", keep: null };
  try {
    const gitDir = git(path, ["rev-parse", "--absolute-git-dir"]);
    const common = git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (gitDir.status !== 0 || common.status !== 0) {
      return { kind: "unknown", keep: `git cannot read it: ${replyLine(gitDir.status !== 0 ? gitDir : common)}` };
    }
    if (samePath(gitDir.stdout.trim(), common.stdout.trim())) return { kind: "checkout", keep: null };
    const repo = join(common.stdout.trim(), "..");
    return { kind: "worktree", keep: keepReason(git, { repo, path }) ?? branchLoss(git, path) };
  } catch (error) {
    return { kind: "unknown", keep: error.message };
  }
}
