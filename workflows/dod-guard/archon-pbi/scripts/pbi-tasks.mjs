// The task loop of a next-ticket build: saving a root's step plans as task
// state, choosing the next task, and committing what a task's worker changed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { discardSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { changedPaths, run } from "./checkout.mjs";
import { readComment, runProcess } from "./discoveries.mjs";
import { readJson, writeJson } from "./pbi-io.mjs";
import { commitPlan, commitSubject, newState, nextTask, planOf, recordAttempt } from "./tasks.mjs";

const { parseStepPlans } = await importDodGuard("lib", "step-plan-parse.mjs");

const statePath = (dir) => join(dir, "state.json");

function commentBody(repository, id) {
  return readComment(runProcess, repository, id).body;
}

export function tasksCommand({ dir, repository, issue, branch, tasks }) {
  mkdirSync(dir, { recursive: true });
  const plans = JSON.parse(tasks).map(({ id, comment_id: commentId }) => {
    const body = commentBody(repository, commentId);
    writeFileSync(join(dir, `${id}.md`), body);
    return planOf(id, body);
  });
  const state = newState({ issue: Number(issue), branch, tasks: plans });
  writeJson(statePath(dir), state);
  return JSON.stringify({ issue: state.issue, branch, tasks: plans.map(({ id, tier }) => ({ id, tier })) });
}

export function nextCommand({ dir }) {
  const next = nextTask(readJson(statePath(dir)));
  const plan = next.state === "run" ? join(dir, `${next.task}.md`) : "";
  return JSON.stringify({ model: "", agent: "", failures: "", ...next, plan });
}

function commitTask({ repo, state, task, plan }) {
  const body = readFileSync(plan, "utf8");
  const verdict = commitPlan({
    branch: run("git", ["branch", "--show-current"], repo),
    expected: state.branch,
    changed: changedPaths(repo),
    planFiles: parseStepPlans(body).flatMap(({ files }) => files),
  });
  if (verdict.problem) {
    return { problem: verdict.problem, stray: verdict.stray ?? [] };
  }
  if (verdict.paths.length === 0) {
    return { problem: "", stray: [] };
  }
  const headline = commitSubject(body, { task, issue: state.issue });
  // commitPlan has checked that every changed path is the plan's, so this stages
  // only those. Naming them would fail: git refuses a path the worker already
  // moved or removed with git mv or git rm, as it is in neither the tree nor the index.
  run("git", ["add", "-A"], repo);
  run("git", ["commit", "-q", "-m", headline], repo);
  return { problem: "", stray: [] };
}

// The worker never commits (its agent file says so); this commits what it
// changed once the plan's file list accounts for every path.
// `result` names the file that holds the attempt's report, which a long one
// keeps off the command line.
export function recordCommand({ dir, repo, task, model, result }) {
  const state = readJson(statePath(dir));
  const { outcome, summary } = readJson(result);
  const plan = join(dir, `${task}.md`);
  const { problem, stray } = outcome === "done" ? commitTask({ repo, state, task, plan }) : { problem: "", stray: [] };
  const recorded = recordAttempt(state, { task, model, outcome, summary, problem, stray });
  writeJson(statePath(dir), recorded);
  const attempt = recorded.tasks.find(({ id }) => id === task).attempts.at(-1);
  if (attempt.outcome === "plan-defect") {
    discardAttempt(repo);
  }
  return JSON.stringify({ task, outcome: attempt.outcome, problem });
}

// A plan defect ends the task loop, and refine corrects the plan before any
// worker runs it again from the last commit. The refused attempt's
// uncommitted edits in the run's own worktree are dropped, or settle would
// keep them as unfinished work and park the root.
function discardAttempt(repo) {
  run("git", ["reset", "-q", "--hard", "HEAD"], repo);
  run("git", ["clean", "-fdq"], repo);
  discardSubmodules(repo);
}

// The task loop's until_bash: exit 0 once no task is left to run, which a
// plan defect also ends.
export function leftCommand({ dir }) {
  return { out: "", code: nextTask(readJson(statePath(dir))).state === "run" ? 1 : 0 };
}

export function statusCommand({ dir }) {
  const next = nextTask(readJson(statePath(dir)));
  return JSON.stringify({ state: next.state, blocked: next.blocked ?? "" });
}
