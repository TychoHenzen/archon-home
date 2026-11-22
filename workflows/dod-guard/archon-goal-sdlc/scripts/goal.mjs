// The goal-sdlc workflow's script nodes. Each command reads the files and
// flags its node passes, decides through route.mjs, step.mjs or tasks.mjs, and
// prints JSON for the node's output_format.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { pinnedRoute, route, settle } from "./route.mjs";
import { stepOf } from "./step.mjs";
import { commitPlan, newState, nextTask, planOf, recordAttempt } from "./tasks.mjs";

const { parseStepPlans } = await importDodGuard("lib", "step-plan-parse.mjs");
const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");
const { classifyQueue } = await importDodGuard("lib", "queue-classifier.mjs");
const { localDate } = await importDodGuard("lib", "friction-log.mjs");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const historyOf = (path) => (existsSync(path) ? readJson(path) : []);
const statePath = (dir) => join(dir, "state.json");
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

// review-pr scans with quality-guard, so a missing or disabled one would stop
// the first review after every earlier stage had already spent.
export function guardProblem(plugins) {
  const guard = plugins.find((plugin) => String(plugin.id).startsWith("quality-guard@"));
  if (!guard) {
    return "claude plugin list shows no quality-guard@ entry; review-pr cannot scan";
  }
  return guard.enabled ? "" : `quality-guard is disabled; run: claude plugin enable ${guard.id}`;
}

const firstLineOf = (result) =>
  result.stderr?.trim().split("\n")[0] || result.error?.message || `exit ${result.status}`;
const remotesOf = (repo) => run("git", ["remote"], repo).split("\n").filter(Boolean);

// gh names the repository from the checkout's remotes. With no remote there is
// nowhere to deliver to; with one that gh cannot read, the GitHub token the run
// uses lacks access, and Archon hands its runs the GH_TOKEN from its .env.
export function repositoryProblem({ repo, remotes, said }) {
  if (remotes.length === 0) {
    return (
      `${repo} has no git remote, so it is not a checkout of a GitHub repository; ` +
      "start the run from a checkout of the repository the work belongs to"
    );
  }
  return (
    `gh cannot read the repository behind ${repo}'s remote (gh repo view: ${said}); ` +
    "the GitHub token this run uses, GH_TOKEN when it is set, needs access to that repository"
  );
}

function repositoryOf(repo) {
  const args = ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"];
  const view = spawnSync("gh", args, { cwd: repo, encoding: "utf8" });
  if (view.status === 0) {
    return view.stdout.trim();
  }
  throw new Error(repositoryProblem({ repo, remotes: remotesOf(repo), said: firstLineOf(view) }));
}

// A token that can read but not push lets a run interview, file and implement,
// and then fail at its first push. A dry-run push asks the remote for write
// access and changes nothing there.
export function pushProblem(repo) {
  const remotes = remotesOf(repo);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const probe = spawnSync("git", ["push", "--dry-run", "--quiet", remote, "HEAD:refs/heads/archon-preflight-probe"], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (probe.status === 0) {
    return "";
  }
  return (
    `the GitHub token this run uses cannot push to ${remote} (git push --dry-run: ${firstLineOf(probe)}); ` +
    "give that token write access to the repository's contents"
  );
}

// Every stage switches branches in the checkout, so a run in the person's own
// checkout would move it off their branch. Only a linked worktree, such as the
// one `archon workflow run --branch` makes, has a git dir apart from the
// common one.
export function inPlaceProblem({ repo, gitDir, commonDir }) {
  if (resolve(gitDir) !== resolve(commonDir)) {
    return "";
  }
  return (
    `this run works in ${repo} itself, and every stage switches branches there; ` +
    "start it with --branch <name> so it runs in a worktree of its own"
  );
}

// goal-sdlc "Tool availability", for every workflow that runs goal-sdlc-root:
// a GitHub repository the run's token can read and push to, a worktree of the
// run's own, a clean checkout, and the plugin list review-prep reads. `dir` is
// the run's $ARTIFACTS_DIR.
export function preflight({ dir }) {
  const repo = process.cwd();
  const repository = repositoryOf(repo);
  const blocked =
    pushProblem(repo) ||
    inPlaceProblem({
      repo,
      gitDir: run("git", ["rev-parse", "--absolute-git-dir"], repo),
      commonDir: run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], repo),
    });
  if (blocked) {
    throw new Error(blocked);
  }
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    throw new Error(`checkout is not clean; every stage switches branches in it: ${dirty.join(", ")}`);
  }
  const listing = run("claude", ["plugin", "list", "--json"], repo);
  writeFileSync(join(dir, "plugins.json"), `${listing}\n`);
  const problem = guardProblem(JSON.parse(listing));
  if (problem) {
    throw new Error(problem);
  }
  mkdirSync(join(dir, "goal-sdlc"), { recursive: true });
  return { repository };
}

function writes({ plan }) {
  const { closes, statusRepairs } = readJson(plan);
  return String(closes.length + statusRepairs.length);
}

// select-next keeps a group's status only for the root it selects, so a pinned
// route classifies the annotated snapshot itself, the way select-next does.
function pinnedQueue(path) {
  const snapshot = { items: [], issues: [], pullRequests: [], ...readJson(path) };
  const { groups, missingEvidence } = classifyQueue(snapshot, { today: snapshot.today ?? localDate(new Date()) });
  return {
    groups: groups.map(({ rootIssueNumber, decision }) => ({
      rootIssueNumber,
      kind: decision.kind,
      status: decision.status ?? null,
      reasons: decision.reasons,
    })),
    missingEvidence,
  };
}

// An empty --issue is goal-sdlc's whole queue; a number pins the run to that root.
function routeCommand({ selection, history, issue = "", snapshot }) {
  if (issue === "") {
    return JSON.stringify(route(readJson(selection), historyOf(history)));
  }
  const pinned = Number(issue);
  if (!Number.isInteger(pinned) || pinned < 1 || !snapshot) {
    throw new Error(`a pinned route needs --issue=<number> and --snapshot, not --issue=${issue}`);
  }
  return JSON.stringify(pinnedRoute(pinnedQueue(snapshot), historyOf(history), pinned));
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
    preflight: (args) => JSON.stringify(preflight(args)),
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
