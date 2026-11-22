import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { changedPaths, guardProblem, inPlaceProblem, pushProblem, repositoryProblem } from "./goal.mjs";
import { pinnedRoute, route, settle } from "./route.mjs";
import { stepOf } from "./step.mjs";
import { commitPlan, newState, nextTask, planOf, recordAttempt } from "./tasks.mjs";

const GOAL = fileURLToPath(new URL("./goal.mjs", import.meta.url));

function selection({ groups = [], selected = null, queueState = "ready" } = {}) {
  return { groups, selected, queueState };
}

test("route sends a needs-refinement root to refinement before the selected root", () => {
  const groups = [{ rootIssueNumber: 4, kind: "needs-refinement", reasons: ["no refinement record"] }];
  const result = route(selection({ groups, selected: { rootIssueNumber: 9, status: "Todo" } }), []);
  assert.deepEqual(result, { action: "refine", issue: 4, reason: "no refinement record" });
});

test("route parks a root that still needs refinement after this run refined it", () => {
  const groups = [{ rootIssueNumber: 4, kind: "needs-refinement", reasons: ["ids disagree"] }];
  const result = route(selection({ groups }), [{ issue: 4, owner: "refine", outcome: "advanced" }]);
  assert.equal(result.action, "park");
  assert.match(result.blocked, /still needs refinement: ids disagree/u);
});

test("route maps each Project status to its owner", () => {
  const owner = (status) => route(selection({ selected: { rootIssueNumber: 3, status } }), []).action;
  assert.equal(owner("Backlog"), "refine");
  assert.equal(owner("Todo"), "next-ticket");
  assert.equal(owner("In Progress"), "assess");
});

test("route refines once after step-plan-missing and parks on the second", () => {
  const todo = selection({ selected: { rootIssueNumber: 3, status: "Todo" } });
  const missing = { issue: 3, owner: "next-ticket", outcome: "step-plan-missing" };
  assert.equal(route(todo, [missing]).action, "refine");
  const refined = { issue: 3, owner: "refine", outcome: "advanced" };
  assert.equal(route(todo, [missing, refined]).action, "next-ticket");
  assert.equal(route(todo, [missing, refined, missing]).action, "park");
});

test("route stops with the queue state when nothing is selected", () => {
  assert.deepEqual(route(selection({ queueState: "held" }), []), { action: "stop", issue: null, reason: "queue held" });
});

test("guardProblem accepts only an enabled quality-guard plugin", () => {
  assert.equal(guardProblem([{ id: "quality-guard@dod-guard", enabled: true }]), "");
  assert.match(guardProblem([{ id: "other@x", enabled: true }]), /no quality-guard@ entry/u);
  assert.equal(
    guardProblem([{ id: "quality-guard@dod-guard", enabled: false }]),
    "quality-guard is disabled; run: claude plugin enable quality-guard@dod-guard",
  );
});

const queue = (groups, missingEvidence = []) => ({ groups, missingEvidence });
const group = (rootIssueNumber, kind, status = null, reasons = []) => ({ rootIssueNumber, kind, status, reasons });

test("pinnedRoute routes the pinned root by its own status, not by what select-next would pick", () => {
  const groups = [group(9, "needs-refinement", null, ["no refinement record"]), group(3, "eligible", "Todo")];
  assert.deepEqual(pinnedRoute(queue(groups), [], 3), { action: "next-ticket", issue: 3, reason: "Todo" });
  assert.equal(pinnedRoute(queue([group(3, "eligible", "Backlog")]), [], 3).action, "refine");
  assert.equal(pinnedRoute(queue([group(3, "in-progress", "In Progress")]), [], 3).action, "assess");
});

test("pinnedRoute stops once the pinned root is complete or held", () => {
  const done = queue([group(3, "complete", "Done")]);
  assert.deepEqual(pinnedRoute(done, [], 3), { action: "stop", issue: 3, reason: "#3 is complete" });
  const parked = queue([group(3, "hold", null, ["issue #3 is parked: a; unblocks when: b"])]);
  assert.deepEqual(pinnedRoute(parked, [], 3), {
    action: "stop",
    issue: 3,
    reason: "#3 is held: issue #3 is parked: a; unblocks when: b",
  });
});

test("pinnedRoute refines a pinned root once, then parks it if it still needs refinement", () => {
  const needs = queue([group(3, "needs-refinement", null, ["ids disagree"])]);
  assert.equal(pinnedRoute(needs, [], 3).action, "refine");
  assert.equal(pinnedRoute(needs, [{ issue: 3, owner: "refine", outcome: "advanced" }], 3).action, "park");
});

function routeCli(t, args, files) {
  const dir = scratch(t, "goal-sdlc-route-");
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, name), `${JSON.stringify(value)}\n`);
  }
  const named = args.map((arg) => arg.replace("<dir>", dir));
  return spawnSync(process.execPath, [GOAL, "route", ...named, `--history=${join(dir, "history.json")}`], {
    encoding: "utf8",
  });
}

test("route with an empty --issue routes goal-sdlc's whole queue from the selection", (t) => {
  const result = routeCli(t, ["--issue=", "--selection=<dir>/selection.json"], {
    "selection.json": selection({ queueState: "exhausted" }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { action: "stop", issue: null, reason: "queue exhausted" });
});

test("route --issue classifies the snapshot and stops when the pinned root is not in the queue", (t) => {
  const result = routeCli(t, ["--issue=5", "--snapshot=<dir>/annotated.json"], { "annotated.json": {} });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    action: "stop",
    issue: 5,
    reason: "#5 is not a root in the queue: target repository identity missing",
  });
});

test("settle parks a blocked step with its reasons on one line each", () => {
  const step = { issue: 3, owner: "fix-pr-review", outcome: "blocked", blocked: "a\nb", unblocks_when: "" };
  const decision = settle(step, []);
  assert.equal(decision.park, true);
  assert.equal(decision.blocked, "a b");
  assert.match(decision.unblocks_when, /delete this comment/u);
});

test("settle parks the same stage advancing the same root twice in a row", () => {
  const step = { issue: 3, owner: "fix-pr-review", outcome: "advanced" };
  assert.equal(settle(step, [{ ...step }]).park, true);
  assert.equal(settle(step, [{ ...step, owner: "review-pr" }]).park, false);
  assert.equal(settle(step, [{ ...step, issue: 4 }]).park, false);
});

test("settle parks a root whose stage left work behind, naming the kept commit", () => {
  const step = { issue: 3, owner: "next-ticket", outcome: "advanced" };
  const decision = settle(step, [], { sha: "abc123", branch: "codex/3-x" });
  assert.equal(decision.park, true);
  assert.match(decision.blocked, /kept as abc123 on codex\/3-x/u);
});

const pick = (owner) => ({ owner, issue: 3, blocked: "", unblocks_when: "" });
const advanced = { outcome: "advanced", blocked: "", unblocks_when: "", summary: "done" };

test("stepOf takes next-ticket's result from the stage that ended it", () => {
  const ready = { outcome: "ready" };
  const blockedTasks = stepOf({
    pick: pick("next-ticket"),
    start: ready,
    tasks: { state: "blocked", blocked: "task-2 failed" },
  });
  assert.deepEqual([blockedTasks.outcome, blockedTasks.blocked], ["blocked", "task-2 failed"]);
  const missing = stepOf({ pick: pick("next-ticket"), start: { outcome: "step-plan-missing", summary: "task-1" } });
  assert.equal(missing.outcome, "step-plan-missing");
  const finished = stepOf({ pick: pick("next-ticket"), start: ready, tasks: { state: "done" }, finish: advanced });
  assert.equal(finished.outcome, "advanced");
});

test("stepOf blocks a stage that ended without a result", () => {
  const step = stepOf({ pick: pick("review-pr"), review: null });
  assert.equal(step.outcome, "blocked");
  assert.match(step.blocked, /review-pr ended without a result/u);
});

test("planOf reads the tier line and refuses a comment for another task", () => {
  assert.equal(planOf("task-1", "## Step plan: task-1\nTier: standard\n").tier, "standard");
  assert.equal(planOf("task-1", "## Step plan: task-1\nTier: cheap\n").tier, "cheap");
  assert.throws(() => planOf("task-1", "## Step plan: task-2\n"), /not headed/u);
});

function failTimes(state, count) {
  let current = state;
  for (let index = 0; index < count; index += 1) {
    const { task, model } = nextTask(current);
    current = recordAttempt(current, { task, model, outcome: "failed", summary: `try ${index + 1}` });
  }
  return current;
}

test("nextTask climbs one rung after each send-back and blocks after the strong tier", () => {
  const cheap = newState({ issue: 3, branch: "codex/3-x", tasks: [planOf("task-1", "## Step plan: task-1\n")] });
  const models = [0, 1, 2, 3, 4].map((count) => nextTask(failTimes(cheap, count)).model);
  assert.deepEqual(models, ["small", "small", "medium", "medium", "large"]);
  const exhausted = nextTask(failTimes(cheap, 5));
  assert.equal(exhausted.state, "blocked");
  assert.match(exhausted.blocked, /attempt 5 on large: try 5/u);
  const standard = newState({
    issue: 3,
    branch: "b",
    tasks: [planOf("task-1", "## Step plan: task-1\nTier: standard\n")],
  });
  assert.equal(nextTask(failTimes(standard, 3)).state, "blocked");
});

test("a done attempt with a workflow problem counts as failed", () => {
  const state = newState({ issue: 3, branch: "b", tasks: [planOf("task-1", "## Step plan: task-1\n")] });
  const after = recordAttempt(state, {
    task: "task-1",
    model: "small",
    outcome: "done",
    summary: "ok",
    problem: "stray",
  });
  assert.equal(nextTask(after).model, "small");
  const done = recordAttempt(state, { task: "task-1", model: "small", outcome: "done", summary: "ok", problem: "" });
  assert.equal(nextTask(done).state, "done");
});

test("commitPlan refuses a wrong branch and paths the plan does not own", () => {
  const base = { branch: "codex/3-x", expected: "codex/3-x", planFiles: ["src/a.mjs"] };
  assert.deepEqual(commitPlan({ ...base, changed: ["src/a.mjs"] }), { paths: ["src/a.mjs"] });
  assert.match(commitPlan({ ...base, changed: ["src/a.mjs", "notes.md"] }).problem, /notes\.md/u);
  assert.match(commitPlan({ ...base, branch: "master", changed: [] }).problem, /not codex\/3-x/u);
});

function goal(args, cwd) {
  return spawnSync(process.execPath, [GOAL, ...args], { cwd, encoding: "utf8" });
}

function taskRepo(t) {
  const repo = initRepo(t, "goal-sdlc-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/3-x"]);
  const dir = scratch(t, "goal-sdlc-tasks-");
  writeFileSync(join(dir, "task-1.md"), "## Step plan: task-1\nFile: a.txt\n");
  const state = newState({ issue: 3, branch: "codex/3-x", tasks: [planOf("task-1", "## Step plan: task-1\n")] });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { repo, dir };
}

const done = JSON.stringify({ outcome: "done", summary: "change a" });

test("record commits the files the plan names and marks the task done", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  const result = goal([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "task-1 for #3: change a");
  assert.equal(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).tasks[0].done, true);
});

test("record fails an attempt that touched a path the plan does not name and commits nothing", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  writeFileSync(join(repo, "stray.txt"), "x\n");
  const result = goal([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(JSON.parse(result.stdout).outcome, "failed");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "init");
  const next = JSON.parse(goal(["next", `--dir=${dir}`]).stdout);
  assert.match(next.failures, /stray\.txt/u);
});

test("inPlaceProblem refuses the main checkout and accepts a linked worktree", (t) => {
  const repo = initRepo(t, "goal-sdlc-place-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const dirsOf = (cwd) => ({
    repo: cwd,
    gitDir: git(cwd, ["rev-parse", "--absolute-git-dir"]),
    commonDir: git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  });
  assert.match(inPlaceProblem(dirsOf(repo)), /start it with --branch <name>/u);
  const tree = join(scratch(t, "goal-sdlc-tree-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "run", tree]);
  assert.equal(inPlaceProblem(dirsOf(tree)), "");
});

test("repositoryProblem tells a folder with no remote apart from a token that cannot see the repository", () => {
  assert.match(
    repositoryProblem({ repo: "C:/r", remotes: [], said: "no git remotes found" }),
    /C:\/r has no git remote, so it is not a checkout of a GitHub repository/u,
  );
  const unseen = repositoryProblem({ repo: "C:/r", remotes: ["origin"], said: "Could not resolve to a Repository" });
  assert.match(unseen, /gh cannot read the repository behind C:\/r's remote \(gh repo view: Could not resolve/u);
  assert.match(unseen, /GH_TOKEN when it is set, needs access/u);
});

test("pushProblem passes a remote that accepts the push and names one that refuses it", (t) => {
  const repo = initRepo(t, "goal-sdlc-push-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const bare = join(scratch(t, "goal-sdlc-bare-"), "remote.git");
  git(repo, ["init", "-q", "--bare", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  assert.equal(pushProblem(repo), "");
  git(repo, ["remote", "set-url", "origin", join(bare, "missing.git")]);
  assert.match(pushProblem(repo), /cannot push to origin \(git push --dry-run: /u);
});

test("changedPaths reports both sides of a staged rename and each untracked file", (t) => {
  const repo = initRepo(t, "goal-sdlc-paths-");
  writeFileSync(join(repo, "old.txt"), "same\n");
  commitAll(repo);
  git(repo, ["mv", "old.txt", "new.txt"]);
  writeFileSync(join(repo, "loose.txt"), "x\n");
  assert.deepEqual(changedPaths(repo).sort(), ["loose.txt", "new.txt", "old.txt"]);
});
