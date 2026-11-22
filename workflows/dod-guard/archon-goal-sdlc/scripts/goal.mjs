// The goal-sdlc workflow's script nodes. Each command reads the files and
// flags its node passes, decides through route.mjs, step.mjs or tasks.mjs, and
// prints JSON for the node's output_format.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { route, settle } from "./route.mjs";
import { stepOf } from "./step.mjs";
import { commitPlan, newState, nextTask, planOf, recordAttempt } from "./tasks.mjs";

const { parseStepPlans } = await importDodGuard("lib", "step-plan-parse.mjs");
const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const historyOf = (path) => (existsSync(path) ? readJson(path) : []);
const statePath = (dir) => join(dir, "state.json");
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

function writes({ plan }) {
  const { closes, statusRepairs } = readJson(plan);
  return String(closes.length + statusRepairs.length);
}

function routeCommand({ selection, history }) {
  return JSON.stringify(route(readJson(selection), historyOf(history)));
}

// goal-sdlc never discards dirty work. A stage that stopped with edits in the
// checkout keeps them on its own issue branch, pushed so they outlive the run.
function keepLeftovers(repo, step) {
  if (changedPaths(repo).length === 0) {
    return null;
  }
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith(`codex/${step.issue}-`)) {
    throw new Error(
      `${step.owner} left uncommitted paths on ${branch || "a detached HEAD"}, not #${step.issue}'s branch`,
    );
  }
  run("git", ["add", "-A"], repo);
  run("git", ["commit", "-q", "-m", `Keep the unfinished work on #${step.issue} after ${step.owner} stopped`], repo);
  run("git", ["push", "-q", "origin", `HEAD:refs/heads/${branch}`], repo);
  return { sha: run("git", ["rev-parse", "HEAD"], repo), branch };
}

function settleCommand({ step: raw, history, repository, repo }) {
  const step = stepOf(JSON.parse(raw));
  const past = historyOf(history);
  const decision = settle(step, past, keepLeftovers(repo, step));
  writeJson(history, [...past, step]);
  if (!decision.park) {
    return { out: JSON.stringify({ step, parked: false }), code: 0 };
  }
  const parked = parkIssue({
    action: "park",
    repository,
    issue: step.issue,
    blocked: decision.blocked,
    unblocksWhen: decision.unblocks_when,
  });
  return { out: JSON.stringify({ step, parked: parked.ok, problem: parked.problem }), code: parked.ok ? 0 : 1 };
}

function commentBody(repository, id) {
  return JSON.parse(run("gh", ["api", `repos/${repository}/issues/comments/${id}`])).body;
}

function tasksCommand({ dir, repository, issue, branch, tasks }) {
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

function nextCommand({ dir }) {
  const next = nextTask(readJson(statePath(dir)));
  const plan = next.state === "run" ? join(dir, `${next.task}.md`) : "";
  return JSON.stringify({ model: "", agent: "", failures: "", ...next, plan });
}

// A porcelain status of R (renamed) or C (copied) carries a second path field.
const TWO_PATHS = /[RC]/u;

// Every path git reports changed, untracked files one by one, and both sides of a rename.
export function changedPaths(repo) {
  const fields = execFileSync("git", ["status", "--porcelain=v1", "-z", "-uall"], { cwd: repo, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const paths = [];
  for (let index = 0; index < fields.length; index += 1) {
    paths.push(fields[index].slice(3));
    if (TWO_PATHS.test(fields[index].slice(0, 2))) {
      index += 1;
      paths.push(fields[index]);
    }
  }
  return paths;
}

function commitTask({ repo, state, task, summary, plan }) {
  const verdict = commitPlan({
    branch: run("git", ["branch", "--show-current"], repo),
    expected: state.branch,
    changed: changedPaths(repo),
    planFiles: parseStepPlans(readFileSync(plan, "utf8")).flatMap(({ files }) => files),
  });
  if (verdict.problem || verdict.paths.length === 0) {
    return verdict.problem ?? "";
  }
  const headline = `${task} for #${state.issue}: ${summary.split("\n")[0]}`.slice(0, 72);
  run("git", ["add", "-A", "--", ...verdict.paths], repo);
  run("git", ["commit", "-q", "-m", headline], repo);
  return "";
}

// The worker never commits (its agent file says so); this commits what it
// changed once the plan's file list accounts for every path.
function recordCommand({ dir, repo, task, model, result }) {
  const state = readJson(statePath(dir));
  const { outcome, summary } = JSON.parse(result);
  const plan = join(dir, `${task}.md`);
  const problem = outcome === "done" ? commitTask({ repo, state, task, summary, plan }) : "";
  writeJson(statePath(dir), recordAttempt(state, { task, model, outcome, summary, problem }));
  return JSON.stringify({ task, outcome: problem ? "failed" : outcome, problem });
}

// The task loop's until_bash: exit 0 once no task is left to run.
function leftCommand({ dir }) {
  return { out: "", code: nextTask(readJson(statePath(dir))).state === "run" ? 1 : 0 };
}

function statusCommand({ dir }) {
  const next = nextTask(readJson(statePath(dir)));
  return JSON.stringify({ state: next.state, blocked: next.blocked ?? "" });
}

runCli({
  url: import.meta.url,
  name: "goal.mjs",
  commands: {
    writes,
    route: routeCommand,
    settle: settleCommand,
    tasks: tasksCommand,
    next: nextCommand,
    record: recordCommand,
    left: leftCommand,
    status: statusCommand,
  },
});
