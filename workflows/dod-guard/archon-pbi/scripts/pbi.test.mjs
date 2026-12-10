import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addAssets, commitAll, git, initRepo, moveAssets, scratch } from "../../archon-shared/scripts/testing.mjs";
import {
  changedPaths,
  freshBase,
  guardProblem,
  inPlaceProblem,
  pickFrom,
  provePicked,
  pushFailure,
  pushProblem,
  repositoryProblem,
  rootsTaken,
  routeOf,
  setAside,
  sweepSnapshot,
} from "./pbi.mjs";
import { stepOf } from "./step.mjs";
import { commitPlan, commitSubject, newState, nextTask, planOf, recordAttempt } from "./tasks.mjs";

const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));

test("guardProblem accepts only an enabled quality-guard plugin", () => {
  assert.equal(guardProblem([{ id: "quality-guard@dod-guard", enabled: true }]), "");
  assert.match(guardProblem([{ id: "other@x", enabled: true }]), /no quality-guard@ entry/u);
  assert.equal(
    guardProblem([{ id: "quality-guard@dod-guard", enabled: false }]),
    "quality-guard is disabled; run: claude plugin enable quality-guard@dod-guard",
  );
});

const pick = (owner) => ({ owner, issue: 3, blocked: "", unblocks_when: "" });
const advanced = { outcome: "advanced", blocked: "", unblocks_when: "", summary: "done" };
const skipped = { outcome: "skip", blocked: "", unblocks_when: "", summary: "a chore" };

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

// A spec build (tdd.mjs) ends at whichever of its steps stopped it: the start,
// the example loop, the finish, or the draft pull request.
test("stepOf takes a spec build's result from the step that ended it", () => {
  const start = { outcome: "ready", summary: "codex/3-x: 2 of 2 examples left to build" };
  const done = { state: "done", blocked: "" };
  const pushed = { outcome: "ready", refactor: "kept", blocked: "", unblocks_when: "", summary: "pushed" };
  const spec = (extra) => stepOf({ pick: pick("next-ticket"), tddStart: start, tddState: null, tddFinish: null, buildSubmit: null, ...extra });
  const taken = { outcome: "blocked", blocked: "#3 is assigned to someone else", unblocks_when: "They hand it back.", summary: "taken" };
  const notStarted = spec({ tddStart: taken, tddState: { state: "blocked", blocked: "never started" } });
  assert.deepEqual([notStarted.outcome, notStarted.blocked], ["blocked", "#3 is assigned to someone else"]);
  const stuck = spec({ tddState: { state: "blocked", blocked: "Both tries failed for E1" } });
  assert.deepEqual([stuck.outcome, stuck.blocked, stuck.summary], ["blocked", "Both tries failed for E1", start.summary]);
  const unpushed = { ...pushed, outcome: "blocked", refactor: "none", blocked: "not on origin" };
  assert.equal(spec({ tddState: done, tddFinish: unpushed }).blocked, "not on origin");
  assert.equal(spec({ tddState: done, tddFinish: pushed, renderStart: skipped, buildSubmit: advanced }).outcome, "advanced");
  assert.match(spec({ tddState: done, tddFinish: pushed, buildSubmit: advanced }).blocked, /ended without reporting a result/u, "a render gate that never reported");
  assert.match(spec({ tddState: done, tddFinish: pushed }).blocked, /ended without reporting a result/u);
  assert.match(spec({}).blocked, /ended without reporting a result/u, "a state step that failed");
});

test("stepOf records a spec as advanced only once the step that asks the owner's questions ran", () => {
  const refine = { pick: pick("refine"), refine: null };
  assert.equal(stepOf({ ...refine, spec: advanced, gate: { state: "asked" } }).outcome, "advanced");
  assert.equal(stepOf({ ...refine, spec: advanced, gate: { state: "ready" } }).outcome, "advanced");
  assert.equal(stepOf({ ...refine, spec: advanced, gate: { state: "split" } }).outcome, "advanced");
  const failed = stepOf({ ...refine, spec: advanced, gate: null });
  assert.match(failed.blocked, /the step that asks the owner's questions ended without a result/u);
  const stopped = stepOf({ ...refine, spec: advanced, gate: { state: "blocked", blocked: "no marker" } });
  assert.deepEqual([stopped.outcome, stopped.blocked, stopped.summary], ["blocked", "no marker", "done"]);
  const closed = { ...advanced, outcome: "closed" };
  assert.equal(stepOf({ ...refine, spec: closed, gate: null }).outcome, "closed");
  assert.equal(stepOf({ pick: pick("refine"), refine: advanced, spec: null, gate: null }).outcome, "advanced");
});

// The plain build (plain-cli.mjs) ends at whichever of its steps stopped it:
// the start, the implement session, the push check, or the draft pull request.
test("stepOf takes a plain build's result from the step that ended it", () => {
  const start = { outcome: "ready", branch: "codex/3-x", blocked: "", unblocks_when: "", summary: "codex/3-x: 2 acceptance criteria" };
  const pushed = { outcome: "ready", blocked: "", unblocks_when: "", summary: "pushed" };
  const plain = (extra) => stepOf({ pick: pick("next-ticket"), plainStart: start, implement: null, plainFinish: null, buildSubmit: null, ...extra });
  const taken = { outcome: "blocked", blocked: "#3 is assigned to someone else", unblocks_when: "They hand it back.", summary: "taken" };
  assert.equal(plain({ plainStart: taken }).blocked, "#3 is assigned to someone else");
  const unmet = { outcome: "blocked", blocked: "E2 cannot be met", unblocks_when: "", question: "Drop E2?", summary: "E1 done" };
  assert.deepEqual([plain({ implement: unmet }).blocked, plain({ implement: unmet }).question], ["E2 cannot be met", "Drop E2?"]);
  const dirty = { outcome: "blocked", blocked: "left uncommitted paths: a.js", unblocks_when: "", summary: "dirty" };
  assert.equal(plain({ implement: advanced, plainFinish: dirty }).blocked, "left uncommitted paths: a.js");
  assert.equal(plain({ implement: advanced, plainFinish: pushed, renderStart: skipped, buildSubmit: advanced }).outcome, "advanced");
  assert.match(plain({ implement: advanced, plainFinish: pushed }).blocked, /ended without reporting a result/u);
  assert.match(plain({}).blocked, /ended without reporting a result/u, "an implement session that failed");
});

// The render gate (render.mjs) stands between a pushed build and its draft
// pull request. A root it skips goes straight on; any other needs the show
// session's frames and a finish that passed them.
test("stepOf passes a build to its pull request only through the render gate", () => {
  const start = { outcome: "ready", branch: "codex/3-x", blocked: "", unblocks_when: "", summary: "codex/3-x" };
  const pushed = { outcome: "ready", blocked: "", unblocks_when: "", summary: "pushed" };
  const gate = (extra) =>
    stepOf({ pick: pick("next-ticket"), plainStart: start, implement: advanced, plainFinish: pushed, buildSubmit: null, ...extra });
  const ready = { outcome: "ready", blocked: "", unblocks_when: "", summary: "#3 is a feature" };
  const unseen = { outcome: "blocked", blocked: "#3's render check found what a player cannot see: E1", unblocks_when: "The build changes the game.", summary: "x" };
  const noFrames = { outcome: "blocked", blocked: "the capture failed twice", unblocks_when: "", question: "", summary: "no frames" };
  const cannot = { outcome: "blocked", blocked: "the branch has no capture tool", unblocks_when: "Someone adds it.", summary: "x" };
  assert.equal(gate({ renderStart: skipped, buildSubmit: advanced }).outcome, "advanced");
  assert.equal(gate({ renderStart: cannot }).blocked, "the branch has no capture tool");
  assert.equal(gate({ renderStart: ready, show: noFrames, renderFinish: unseen }).blocked, "the capture failed twice");
  assert.match(gate({ renderStart: ready, show: null }).blocked, /ended without reporting a result/u);
  const held = gate({ renderStart: ready, show: advanced, renderFinish: unseen, buildSubmit: advanced });
  assert.deepEqual([held.outcome, held.blocked], ["blocked", unseen.blocked], "a build the frames do not show never reaches its pull request");
  assert.match(gate({ renderStart: ready, show: advanced, renderFinish: null }).blocked, /ended without reporting a result/u);
  assert.equal(gate({ renderStart: ready, show: advanced, renderFinish: { ...ready, summary: "E1 shown" }, buildSubmit: advanced }).outcome, "advanced");
});

test("stepOf blocks a stage that ended without a result", () => {
  const step = stepOf({ pick: pick("review-pr"), review: null });
  assert.equal(step.outcome, "blocked");
  assert.match(step.blocked, /^The code review stage on #3 ended without reporting a result/u);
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
  assert.match(exhausted.blocked, /attempt 1 \(haiku\): try 1; .*attempt 5 \(opus\): try 5$/u);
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
  assert.deepEqual(commitPlan({ ...base, changed: ["src/a.mjs", "notes.md"] }).stray, ["notes.md"]);
});

test("a second stray-path refusal in a row is a plan defect, not a reason to climb tiers", () => {
  const state = newState({ issue: 3, branch: "b", tasks: [planOf("task-3", "## Step plan: task-3\n")] });
  const refused = (current) =>
    recordAttempt(current, {
      task: "task-3",
      model: nextTask(current).model,
      outcome: "done",
      summary: "renamed the files",
      problem: "changed paths the plan does not name: new/a.cs",
      stray: ["new/a.cs"],
    });
  const once = refused(state);
  assert.deepEqual([nextTask(once).state, nextTask(once).model], ["run", "small"]);
  const twice = nextTask(refused(once));
  assert.equal(twice.state, "plan-defect");
  assert.match(twice.blocked, /task-3 does not list every file .*Two attempts in a row .*: new\/a\.cs/u);
});

test("a worker's plan-defect stops the task at once", () => {
  const state = newState({ issue: 3, branch: "b", tasks: [planOf("task-1", "## Step plan: task-1\n")] });
  const after = recordAttempt(state, {
    task: "task-1",
    model: "small",
    outcome: "plan-defect",
    summary: "step 2 edits Foo.cs, which does not exist",
    problem: "",
  });
  const next = nextTask(after);
  assert.equal(next.state, "plan-defect");
  assert.match(next.blocked, /task-1 cannot be carried out as written: step 2 edits Foo\.cs/u);
});

test("an empty task list is done at once, so finish rebinds the handoff at the head", () => {
  assert.equal(nextTask(newState({ issue: 3, branch: "b", tasks: [] })).state, "done");
});

test("stepOf records a plan defect from the task loop or from finish", () => {
  const ready = { outcome: "ready" };
  const fromTasks = stepOf({
    pick: pick("next-ticket"),
    start: ready,
    tasks: { state: "plan-defect", blocked: "The step plan for task-3 does not list every file" },
  });
  assert.deepEqual([fromTasks.outcome, fromTasks.blocked], ["plan-defect", "The step plan for task-3 does not list every file"]);
  const fromFinish = stepOf({
    pick: pick("next-ticket"),
    start: ready,
    tasks: { state: "done" },
    finish: { outcome: "plan-defect", blocked: "a check runs only on a pull request", unblocks_when: "", summary: "s" },
  });
  assert.equal(fromFinish.outcome, "plan-defect");
});

function pbi(args, cwd) {
  return spawnSync(process.execPath, [PBI, ...args], { cwd, encoding: "utf8" });
}

function taskRepo(t) {
  const repo = initRepo(t, "pbi-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/3-x"]);
  const dir = scratch(t, "pbi-tasks-");
  writeFileSync(join(dir, "task-1.md"), "## Step plan: task-1\nCommit: fix: change a (#3)\nFile: a.txt\n");
  const state = newState({ issue: 3, branch: "codex/3-x", tasks: [planOf("task-1", "## Step plan: task-1\n")] });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { repo, dir };
}

const done = JSON.stringify({ outcome: "done", summary: "change a" });

test("record commits the files the plan names and marks the task done", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  const result = pbi([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "fix: change a (#3)");
  assert.equal(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).tasks[0].done, true);
});

test("commitSubject takes the plan's Commit line, else the task and issue, never the report", () => {
  const plan = "## Step plan: task-2\n\n  Commit: refactor: move tile loading (#476)  \nFile: a.cs\n";
  assert.equal(commitSubject(plan, { task: "task-2", issue: 476 }), "refactor: move tile loading (#476)");
  assert.equal(commitSubject("## Step plan: task-2\nCommit:\nFile: a.cs\n", { task: "task-2", issue: 476 }), "task-2 for #476");
  assert.equal(commitSubject("## Step plan: task-2\nFile: a.cs\n", { task: "task-2", issue: 476 }), "task-2 for #476");
});

test("record commits a move and a delete the worker already staged", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "gone.txt"), "x\n");
  commitAll(repo);
  writeFileSync(join(dir, "task-1.md"), "## Step plan: task-1\nFile: a.txt\nFile: b.txt\nFile: gone.txt\n");
  git(repo, ["mv", "a.txt", "b.txt"]);
  git(repo, ["rm", "-q", "gone.txt"]);
  const result = pbi([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["ls-files"]), "b.txt");
});

test("record fails an attempt that touched a path the plan does not name and commits nothing", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  writeFileSync(join(repo, "stray.txt"), "x\n");
  const result = pbi([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(JSON.parse(result.stdout).outcome, "failed");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "init");
  const next = JSON.parse(pbi(["next", `--dir=${dir}`]).stdout);
  assert.match(next.failures, /stray\.txt/u);
});

test("record drops a refused attempt's edits once a repeat makes it a plan defect", (t) => {
  const { repo, dir } = taskRepo(t);
  const record = () =>
    pbi(["record", `--dir=${dir}`, `--repo=${repo}`, "--task=task-1", "--model=small", `--result=${done}`]);
  writeFileSync(join(repo, "a.txt"), "two\n");
  writeFileSync(join(repo, "stray.txt"), "x\n");
  assert.equal(JSON.parse(record().stdout).outcome, "failed");
  const second = record();
  assert.equal(JSON.parse(second.stdout).outcome, "plan-defect", second.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "init");
  assert.equal(JSON.parse(pbi(["status", `--dir=${dir}`]).stdout).state, "plan-defect");
});

test("record puts back a submodule a refused attempt moved once a repeat makes it a plan defect", (t) => {
  const { repo, dir } = taskRepo(t);
  const assets = addAssets(t, repo);
  const recorded = git(join(repo, "Assets"), ["rev-parse", "HEAD"]);
  const record = () =>
    pbi(["record", `--dir=${dir}`, `--repo=${repo}`, "--task=task-1", "--model=small", `--result=${done}`]);
  moveAssets(repo, assets, "two\n");
  writeFileSync(join(repo, "Assets", "stray.txt"), "x\n");
  assert.equal(JSON.parse(record().stdout).outcome, "failed");
  const second = record();
  assert.equal(JSON.parse(second.stdout).outcome, "plan-defect", second.stderr);
  assert.equal(git(join(repo, "Assets"), ["rev-parse", "HEAD"]), recorded);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "add Assets");
});

test("inPlaceProblem refuses the main checkout and accepts a linked worktree", (t) => {
  const repo = initRepo(t, "pbi-place-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const dirsOf = (cwd) => ({
    repo: cwd,
    gitDir: git(cwd, ["rev-parse", "--absolute-git-dir"]),
    commonDir: git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  });
  assert.match(inPlaceProblem(dirsOf(repo)), /start it with --branch <name>/u);
  const tree = join(scratch(t, "pbi-tree-"), "wt");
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
  const repo = initRepo(t, "pbi-push-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const bare = join(scratch(t, "pbi-bare-"), "remote.git");
  git(repo, ["init", "-q", "--bare", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  assert.equal(pushProblem(repo), "");
  git(repo, ["remote", "set-url", "origin", join(bare, "missing.git")]);
  assert.match(pushProblem(repo), /cannot push to origin \(git push --dry-run: /u);
});

const TOKEN_ADVICE = "give that token write access to the repository's contents";
const GITCONFIG_WARNING = "warning: unable to access '/home/runner/.gitconfig': Permission denied";
const failedPush = (...lines) => ({ status: 128, stderr: `${lines.join("\n")}\n` });

test("E1: a trial push that fails after a .gitconfig warning quotes the error and spares the token", () => {
  const unresolved =
    "fatal: unable to access 'https://github.com/TychoHenzen/archon-home.git/': Could not resolve host: github.com";
  assert.equal(
    pushFailure("origin", failedPush(GITCONFIG_WARNING, unresolved)),
    `this run cannot push to origin (git push --dry-run: ${unresolved}); git's output shows no refusal of the token, ` +
      "so the failure came from git on this machine or the network, not from the token's access",
  );
});

test("E1: a trial push that an unreadable global git config stops names git's error, not the token", (t) => {
  const repo = initRepo(t, "pbi-push-config-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const bare = join(scratch(t, "pbi-bare-"), "remote.git");
  git(repo, ["init", "-q", "--bare", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  // A folder where git expects its global config file is one it cannot read.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: scratch(t, "pbi-gitconfig-") };

  const said = pushProblem(repo, { env });
  assert.match(said, /^this run cannot push to origin \(git push --dry-run: fatal: /u);
  assert.doesNotMatch(said, /token this run uses|write access/u);
});

test("E2: a trial push refused with 403 behind a warning quotes the refusal and keeps the token advice", () => {
  const permission = "remote: Permission to TychoHenzen/archon-home.git denied to archon-bot.";
  const forbidden =
    "fatal: unable to access 'https://github.com/TychoHenzen/archon-home.git/': The requested URL returned error: 403";
  assert.equal(
    pushFailure("origin", failedPush(GITCONFIG_WARNING, permission, forbidden)),
    `the GitHub token this run uses cannot push to origin (git push --dry-run: ${permission}); ${TOKEN_ADVICE}`,
  );
});

test("a refusal with no warning gives the token advice word for word, whichever way the remote refuses", () => {
  const refusals = [
    "remote: Permission to o/r.git denied to bot.",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 401",
    "error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403",
    "fatal: Authentication failed for 'https://github.com/o/r.git/'",
  ];
  for (const refusal of refusals) {
    assert.equal(
      pushFailure("origin", { status: 128, stderr: `${refusal}\r\nfatal: the second line\r\n` }),
      `the GitHub token this run uses cannot push to origin (git push --dry-run: ${refusal}); ${TOKEN_ADVICE}`,
    );
  }
});

test("a trial push that printed only warnings quotes the first of them", () => {
  const said = pushFailure("upstream", failedPush(GITCONFIG_WARNING, "warning: a second warning"));
  assert.match(said, /^this run cannot push to upstream \(git push --dry-run: warning: unable to access '\/home/u);
  assert.match(pushFailure("origin", { status: 1, stderr: "" }), /\(git push --dry-run: exit 1\)/u);
});

// The seams of provePicked, counting what ran. `refused` is what the push
// probe answers and `plugins` what the Claude CLI lists.
const probes = ({ refused = "", plugins = [{ id: "quality-guard@dod-guard", enabled: true }] } = {}) => {
  const ran = [];
  const seams = {
    probe: () => {
      ran.push("push");
      return refused;
    },
    listing: () => {
      ran.push("plugins");
      return JSON.stringify(plugins);
    },
  };
  return { ran, seams };
};

test("a pick that took no root runs neither the push probe nor the plugin listing", (t) => {
  const registry = join(scratch(t, "pbi-prove-"), "plugins.json");
  const { ran, seams } = probes({ refused: "the token cannot push" });
  for (const state of ["idle", "busy", "preview"]) {
    for (const queue of ["build", "merge"]) {
      provePicked({ state, issue: null, reason: "" }, { queue, registry }, seams);
    }
  }
  provePicked({ state: "picked", issue: 3, reason: "Backlog" }, { queue: "refine", registry }, seams);

  assert.deepEqual(ran, []);
  assert.equal(existsSync(registry), false);
});

test("a picked root of the build or merge queue proves push access and saves the plugin list", (t) => {
  for (const queue of ["build", "merge"]) {
    const registry = join(scratch(t, "pbi-prove-"), "plugins.json");
    const { ran, seams } = probes();
    provePicked({ state: "picked", issue: 3, reason: "Todo" }, { queue, registry }, seams);

    assert.deepEqual(ran, ["push", "plugins"]);
    assert.deepEqual(JSON.parse(readFileSync(registry, "utf8")), [{ id: "quality-guard@dod-guard", enabled: true }]);
  }
});

test("a picked root fails the pick with the probe's own message when the run cannot push or review", (t) => {
  const registry = join(scratch(t, "pbi-prove-"), "plugins.json");
  const taken = { state: "picked", issue: 3, reason: "Todo" };
  const refused =
    "the GitHub token this run uses cannot push to origin (git push --dry-run: denied); " +
    "give that token write access to the repository's contents";
  const unpushed = probes({ refused });
  assert.throws(() => provePicked(taken, { queue: "build", registry }, unpushed.seams), { message: refused });
  assert.deepEqual(unpushed.ran, ["push"], "the plugin listing does not start once the push is refused");

  const unguarded = probes({ plugins: [{ id: "other@x", enabled: true }] });
  assert.throws(() => provePicked(taken, { queue: "merge", registry }, unguarded.seams), /no quality-guard@ entry; review-pr cannot scan/u);
  const disabled = probes({ plugins: [{ id: "quality-guard@dod-guard", enabled: false }] });
  assert.throws(() => provePicked(taken, { queue: "merge", registry }, disabled.seams), /claude plugin enable quality-guard@dod-guard/u);
  assert.throws(() => provePicked(taken, { queue: "build" }, probes().seams), /needs --registry/u);
});

// reask's own snapshot, which must not be taken while pick's is there.
const never = () => {
  throw new Error("reask took a snapshot of its own");
};

test("reask sweeps the snapshot pick saved and takes none of its own", (t) => {
  const dir = scratch(t, "pbi-sweep-");
  const picked = join(dir, "annotated.json");
  const saved = { repository: "o/r", issues: [{ number: 7, state: "open", comments: [] }], epics: [] };
  writeFileSync(picked, JSON.stringify(saved));

  assert.deepEqual(sweepSnapshot({ picked, repository: "o/r", dir: join(dir, "reask") }, { take: never }), saved);
  assert.equal(existsSync(join(dir, "reask")), false);
});

test("reask takes its own snapshot when pick left none, or left one that does not read", (t) => {
  const dir = scratch(t, "pbi-sweep-");
  const picked = join(dir, "annotated.json");
  const own = join(dir, "reask");
  const calls = [];
  const take = (args) => {
    calls.push(args);
    assert.equal(existsSync(own), true, "the folder its snapshot goes to is there");
    return { issues: [] };
  };

  assert.deepEqual(sweepSnapshot({ picked, repository: "o/r", dir: own }, { take }), { issues: [] });
  writeFileSync(picked, '{"issues": [');
  assert.deepEqual(sweepSnapshot({ picked, repository: "o/r", dir: own }, { take }), { issues: [] });
  assert.deepEqual(sweepSnapshot({ repository: "o/r", dir: own }, { take }), { issues: [] });
  assert.deepEqual(calls, Array(3).fill({ queue: "build", repository: "o/r", dir: own, apply: false }));
});

test("changedPaths reports both sides of a staged rename and each untracked file", (t) => {
  const repo = initRepo(t, "pbi-paths-");
  writeFileSync(join(repo, "old.txt"), "same\n");
  commitAll(repo);
  git(repo, ["mv", "old.txt", "new.txt"]);
  writeFileSync(join(repo, "loose.txt"), "x\n");
  assert.deepEqual(changedPaths(repo).sort(), ["loose.txt", "new.txt", "old.txt"]);
});

const assessed = (owner) =>
  JSON.stringify({ owner, pull_request: 7, branch: "codex/5-x", finding_ids: "", reason: "reviewed and clean" });

test("fit passes on an owner the queue runs and blocks one it never runs", (t) => {
  const cwd = scratch(t, "pbi-fit-");
  const inMerge = pbi(["fit", "--queue=merge", "--issue=5", `--assess=${assessed("complete-pr")}`], cwd);
  assert.equal(inMerge.status, 0, inMerge.stderr);
  assert.equal(JSON.parse(inMerge.stdout).owner, "complete-pr");
  const inBuild = JSON.parse(pbi(["fit", "--queue=build", "--issue=5", `--assess=${assessed("complete-pr")}`], cwd).stdout);
  assert.equal(inBuild.owner, "blocked");
  assert.equal(inBuild.pull_request, 7);
  assert.match(inBuild.blocked, /picked the merge stage, which the build queue never runs\. Its reason: reviewed and clean/u);
});

// The owner wants one review, one fix pass, then the merge: a root whose pull
// request has its review and a later fix or merge commit goes to complete-pr,
// and review-pr is refused there in both queues.
// A spec build opens its own draft pull request, so once one is open the
// build never runs again: the merge queue takes the root from there.
test("fit refuses a spec build on a root whose pull request is open", (t) => {
  const cwd = scratch(t, "pbi-fit-");
  const fit = (build) => JSON.parse(pbi(["fit", "--queue=build", "--issue=5", `--build=${build}`, `--assess=${assessed("next-ticket")}`], cwd).stdout);
  for (const build of ["tdd", "plain"]) {
    const again = fit(build);
    assert.equal(again.owner, "blocked", build);
    assert.match(again.blocked, /^#5 is a spec built from its branch, and its pull request #7 is open/u);
  }
  assert.equal(fit("plan").owner, "next-ticket");
});

test("fit refuses a second review on a reviewed pull request and lets complete-pr through", (t) => {
  const cwd = scratch(t, "pbi-fit-");
  const fit = (queue, owner, reviewed) =>
    JSON.parse(pbi(["fit", `--queue=${queue}`, "--issue=5", `--reviewed=${reviewed}`, `--assess=${assessed(owner)}`], cwd).stdout);
  assert.equal(fit("merge", "complete-pr", true).owner, "complete-pr");
  for (const queue of ["build", "merge"]) {
    const again = fit(queue, "review-pr", true);
    assert.equal(again.owner, "blocked", queue);
    assert.match(again.blocked, /^#5's pull request #7 already has its one review-pr review, so the workflow runs no second one\./u);
  }
  assert.equal(fit("merge", "review-pr", false).owner, "review-pr", "the first review still runs");
  const early = fit("build", "review-pr", false);
  assert.equal(early.owner, "blocked", "the build queue stops at the draft pull request");
  assert.match(early.blocked, /picked the code review stage, which the build queue never runs/u);
});

const picked = (fields) => JSON.stringify({ queue: "build", repository: "o/r", ...fields });

test("close lets the delivery branch go and leaves a run that stopped on its own alone, without reading GitHub", (t) => {
  const repo = initRepo(t, "pbi-close-repo-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/5-x"]);
  const dir = scratch(t, "pbi-close-");
  writeFileSync(join(dir, "pick.json"), picked({ state: "picked", issue: 5, reason: "Todo" }));
  writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "stop", issue: 5, reason: "#5 is complete" }));
  const result = pbi(["close", `--dir=${dir}`, "--max-steps=20"], repo);
  assert.equal(result.status, 0, result.stderr);
  const closed = {
    discoveries: 0,
    parked: false,
    issue: 5,
    reason: "#5 is complete",
    released: "codex/5-x",
    again: false,
    steps: [],
  };
  assert.deepEqual(JSON.parse(result.stdout), closed);
  assert.equal(git(repo, ["branch", "--show-current"]), "");
  assert.equal(JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], repo).stdout).released, "");
});

test("close still reports the run when its branch will not let go, and fails so a person sees it", (t) => {
  const dir = scratch(t, "pbi-close-stuck-");
  writeFileSync(join(dir, "pick.json"), picked({ state: "picked", issue: 5, reason: "Todo" }));
  writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "stop", issue: 5, reason: "#5 is complete" }));
  const result = pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.deepEqual({ ...report, problem: undefined }, {
    discoveries: 0,
    parked: false,
    issue: 5,
    reason: "#5 is complete",
    problem: undefined,
    released: "",
    again: false,
    steps: [],
  });
  assert.match(report.problem, /^the delivery branch stayed checked out here: /u);
});

test("close reports a run that took no root, from pick.json or its absence", (t) => {
  const dir = scratch(t, "pbi-close-idle-");
  const none = JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir).stdout);
  const unchosen = {
    discoveries: 0,
    parked: false,
    issue: null,
    reason: "the run chose no root; its log says why",
    released: "",
    again: false,
    steps: [],
  };
  assert.deepEqual(none, unchosen);
  writeFileSync(join(dir, "pick.json"), picked({ state: "idle", issue: null, reason: "no root waits for the build queue" }));
  const idle = JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir).stdout);
  // Only roots.json keeps the pick's state; see report.
  assert.deepEqual([idle.state, idle.reason], [undefined, "idle: no root waits for the build queue"]);
  writeFileSync(join(dir, "pick.json"), picked({ state: "preview", issue: 7, reason: "Todo" }));
  const preview = JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir).stdout);
  assert.deepEqual([preview.parked, preview.issue, preview.reason], [false, 7, "preview: Todo"]);
});

const step = (issue, outcome) => ({ issue, owner: "refine", outcome, blocked: "", unblocks_when: "", summary: "" });

test("close lets the run take another root once the last one left the queue, and report lists every root", (t) => {
  const repo = initRepo(t, "pbi-close-again-repo-");
  const dir = scratch(t, "pbi-close-again-");
  writeFileSync(join(dir, "history.json"), JSON.stringify([step(5, "blocked"), step(6, "advanced")]));
  const closeOn = (issue, route) => {
    writeFileSync(join(dir, "pick.json"), picked({ queue: "refine", state: "picked", issue, reason: "Backlog" }));
    writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "stop", issue, ...route }));
    const result = pbi(["close", `--dir=${dir}`, "--max-steps=3"], repo);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(rootsTaken(dir), []);
  const held = closeOn(5, { reason: "#5 is held: issue #5 is parked: q", at: "held" });
  assert.deepEqual([held.again, held.steps], [true, [step(5, "blocked")]]);
  const moved = closeOn(6, { reason: "#6 moved to the build queue", at: "build" });
  assert.deepEqual([moved.again, moved.steps], [true, [step(6, "advanced")]]);
  assert.equal(closeOn(6, { reason: "#6 is complete", at: "done" }).again, true);
  // A root whose route stopped with it still in this queue (GitHub's API
  // budget ran low) would be the next pick's root again, so the run ends.
  assert.equal(closeOn(6, { reason: "GitHub's API budget is low; #6 stays", at: "refine" }).again, false);
  // A route.json from before routes said where has no `at`, and never repeats.
  const old = closeOn(6, { reason: "#6 is held: issue #6 is parked: q" });
  assert.equal(old.again, false);
  // A pick that then finds nothing does not hide the last root the run took.
  writeFileSync(join(dir, "pick.json"), picked({ queue: "refine", state: "idle", issue: null, reason: "no root waits" }));
  assert.equal(pbi(["close", `--dir=${dir}`, "--max-steps=3"], repo).status, 0);
  assert.deepEqual(rootsTaken(dir), [5, 6]);
  // The last close on #6 replaced the earlier one, and the list holds issue
  // numbers only, so daily-review reads no other root's reason as the run's.
  assert.deepEqual(JSON.parse(pbi(["report", `--dir=${dir}`], dir).stdout), {
    state: "picked",
    issue: 6,
    reason: "#6 is held: issue #6 is parked: q",
    roots: [5, 6],
  });
});

test("close never lets a run go on from a root whose close failed", (t) => {
  const dir = scratch(t, "pbi-close-again-stuck-");
  writeFileSync(join(dir, "pick.json"), picked({ queue: "refine", state: "picked", issue: 5, reason: "Backlog" }));
  writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "stop", issue: 5, reason: "#5 is held", at: "held" }));
  const result = pbi(["close", `--dir=${dir}`, "--max-steps=3"], dir);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).again, false);
});

// An origin whose default branch moved on while the run worked its last root,
// and the run's checkout left detached at that root's tip, as close leaves it.
test("freshBase starts the run's next root at origin's default branch as it is now, and refuses a dirty checkout", (t) => {
  const origin = scratch(t, "pbi-base-origin-");
  git(origin, ["init", "-q", "--bare", "--initial-branch=main"]);
  const other = initRepo(t, "pbi-base-other-");
  writeFileSync(join(other, "a.txt"), "a\n");
  commitAll(other);
  git(other, ["push", "-q", origin, "HEAD:refs/heads/main"]);
  const repo = initRepo(t, "pbi-base-run-");
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["fetch", "-q", "origin"]);
  git(repo, ["switch", "-q", "-c", "codex/5-x", "origin/main"]);
  writeFileSync(join(repo, "b.txt"), "b\n");
  commitAll(repo, "root 5");
  git(repo, ["switch", "-q", "--detach"]);
  writeFileSync(join(other, "c.txt"), "c\n");
  commitAll(other, "merged elsewhere");
  git(other, ["push", "-q", origin, "HEAD:refs/heads/main"]);
  writeFileSync(join(repo, "b.txt"), "left over\n");
  assert.throws(() => freshBase(repo), /^Error: checkout is not clean after the run's last root; a step would take these paths for its own: b\.txt$/u);
  git(repo, ["checkout", "--", "b.txt"]);
  assert.equal(freshBase(repo), "main");
  assert.deepEqual([git(repo, ["rev-parse", "HEAD"]), git(repo, ["branch", "--show-current"])], [git(other, ["rev-parse", "HEAD"]), ""]);
  assert.equal(existsSync(join(repo, "b.txt")), false);
});

test("report says so when the run closed no root", (t) => {
  const dir = scratch(t, "pbi-report-none-");
  assert.deepEqual(JSON.parse(pbi(["report", `--dir=${dir}`], dir).stdout), {
    state: "none",
    issue: null,
    reason: "the run took no root; its log says why",
    roots: [],
  });
  writeFileSync(join(dir, "pick.json"), picked({ queue: "refine", state: "idle", issue: null, reason: "no root waits" }));
  pbi(["close", `--dir=${dir}`, "--max-steps=3"], dir);
  const idle = JSON.parse(pbi(["report", `--dir=${dir}`], dir).stdout);
  assert.deepEqual([idle.state, idle.issue, idle.reason], ["idle", null, "idle: no root waits"]);
});

test("report drops the Project snapshots of a run that found nothing to do, and every other run keeps them", (t) => {
  const snapshots = ["snapshot.json", "annotated.json", join("reask", "snapshot.json"), join("reask", "annotated.json")];
  const files = [...snapshots, "pick.json"];
  const leftAfter = (prefix, roots) => {
    const dir = scratch(t, prefix);
    mkdirSync(join(dir, "reask"));
    for (const file of files) {
      writeFileSync(join(dir, file), "{}");
    }
    if (roots) {
      writeFileSync(join(dir, "roots.json"), JSON.stringify(roots));
    }
    const result = pbi(["report", `--dir=${dir}`], dir);
    assert.equal(result.status, 0, result.stderr);
    return files.filter((file) => existsSync(join(dir, file)));
  };
  const closed = (state, issue = null) => ({ state, issue, reason: `${state}: x` });
  assert.deepEqual(leftAfter("pbi-report-idle-", [closed("idle")]), ["pick.json"]);
  assert.deepEqual(leftAfter("pbi-report-busy-", [closed("busy"), closed("idle")]), ["pick.json"]);
  assert.deepEqual(leftAfter("pbi-report-took-", [closed("picked", 5), closed("idle")]), files);
  assert.deepEqual(leftAfter("pbi-report-preview-", [closed("preview", 7)]), files);
  assert.deepEqual(leftAfter("pbi-report-unclosed-", null), files);
});

test("setAside moves a root's posted discoveries once, so the next root starts with none", (t) => {
  const dir = scratch(t, "pbi-aside-");
  const folder = join(dir, "discoveries");
  mkdirSync(folder);
  writeFileSync(join(folder, "a.json"), "{}");
  setAside(folder, 5);
  assert.deepEqual([existsSync(folder), existsSync(join(dir, "discoveries-5", "a.json"))], [false, true]);
  mkdirSync(folder);
  setAside(folder, 5);
  assert.equal(existsSync(folder), true);
  setAside(join(dir, "none"), 6);
  assert.equal(existsSync(join(dir, "none-6")), false);
});

test("close refuses to run without the queue's step limit", (t) => {
  const dir = scratch(t, "pbi-close-max-");
  const result = pbi(["close", `--dir=${dir}`], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /close needs --max-steps, the queue's step limit/u);
});

const RUN = "run-1";

// Archon's run log, as LOG_DIR and WORKFLOW_ID name it, with one node the
// provider's usage limit stopped.
function limitedRun(t) {
  const logs = scratch(t, "pbi-logs-");
  const failure = { class: "quota_exhausted", resetAt: "2026-11-23T19:10:00.000Z", evidence: "out of credits" };
  const lines = [
    { type: "workflow_start", workflow_name: "pbi-build-queue" },
    { type: "node_error", step: "task__task-small", execution: { lifecycle: { status: "failed", providerFailure: failure } } },
  ];
  writeFileSync(join(logs, `${RUN}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  return { ...process.env, LOG_DIR: logs, WORKFLOW_ID: RUN };
}

function pbiIn(args, cwd, env) {
  return spawnSync(process.execPath, [PBI, ...args], { cwd, encoding: "utf8", env });
}

test("settle leaves a root the usage limit stopped unparked and out of the history, keeping its leftovers", (t) => {
  const { repo } = taskRepo(t);
  const bare = join(scratch(t, "pbi-settle-bare-"), "remote.git");
  git(repo, ["init", "-q", "--bare", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  writeFileSync(join(repo, "a.txt"), "half done\n");
  const history = join(scratch(t, "pbi-settle-"), "history.json");
  const step = JSON.stringify({ pick: pick("next-ticket"), start: { outcome: "ready" }, tasks: null, finish: null });
  const args = ["settle", `--step=${step}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const result = pbiIn(args, repo, limitedRun(t));
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  const kept = git(repo, ["rev-parse", "HEAD"]);
  assert.equal(settled.parked, false);
  assert.match(settled.waiting, /^task__task-small hit the provider's usage or rate limit, which resets at /u);
  assert.match(settled.waiting, new RegExp(`; its leftovers are kept as ${kept} on codex/3-x$`, "u"));
  assert.equal(existsSync(history), false);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(bare, ["rev-parse", "refs/heads/codex/3-x"]), kept);
});

test("settle hands a stop to the resolver with the reroutes this run has left for the root", (t) => {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-left-");
  const history = join(dir, "history.json");
  const sent = (issue) => ({ issue, owner: "refine", note: "n", reason: "r", followed: true });
  writeFileSync(join(dir, "reroutes.json"), JSON.stringify([sent(3), sent(9)]));
  const submit = { outcome: "blocked", blocked: "The handoff is stale.", unblocks_when: "Rebuild it.", summary: "s", question: "" };
  const step = JSON.stringify({ pick: pick("submit-draft-pr"), submit });
  const args = ["settle", "--queue=build", `--step=${step}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.issue, settled.reroutes_left], ["resolve", 3, "1"]);
  assert.equal(settled.blocked, "The handoff is stale.");
  assert.equal("ask" in settled, false);
});

test("settle tells the resolver a stopped review has no reroutes left, even on its first stop", (t) => {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-review-");
  const history = join(dir, "history.json");
  const review = { outcome: "blocked", blocked: "review-pr stopped at verify", unblocks_when: "u", summary: "s" };
  const step = JSON.stringify({ pick: pick("review-pr"), review });
  const args = ["settle", "--queue=merge", `--step=${step}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.issue, settled.reroutes_left], ["resolve", 3, "0"]);
});

test("close leaves a root the usage limit stopped unparked and its discoveries to the resumed close, without reading GitHub", (t) => {
  const repo = initRepo(t, "pbi-close-limit-repo-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/5-x"]);
  const dir = scratch(t, "pbi-close-limit-");
  writeFileSync(join(dir, "pick.json"), picked({ state: "picked", issue: 5, reason: "In Progress" }));
  writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "next-ticket", issue: 5, reason: "In Progress" }));
  mkdirSync(join(dir, "discoveries"));
  writeFileSync(join(dir, "discoveries", "a.json"), JSON.stringify({ kind: "bug", summary: "found on the way" }));
  const result = pbiIn(["close", `--dir=${dir}`, "--max-steps=20"], repo, limitedRun(t));
  assert.equal(result.status, 0, result.stderr);
  const closed = JSON.parse(result.stdout);
  assert.deepEqual([closed.parked, closed.issue, closed.released, closed.discoveries], [false, 5, "codex/5-x", 0]);
  assert.match(closed.reason, /^task__task-small hit the provider's usage or rate limit, .*so the root stays unparked/u);
  assert.match(closed.reason, /; the run's discoveries post when the resumed run closes$/u);
});

test("pick clears the last root's pick and route, and refuses to run outside an Archon run", (t) => {
  const cwd = scratch(t, "pbi-pick-");
  writeFileSync(join(cwd, "pick.json"), picked({ state: "picked", issue: 5, reason: "Backlog" }));
  writeFileSync(join(cwd, "route.json"), JSON.stringify({ action: "stop", issue: 5, reason: "#5 is held", at: "held" }));
  const env = { ...process.env };
  delete env.WORKFLOW_ID;
  const args = [PBI, "pick", "--queue=build", "--workflow=pbi-build-queue", "--repository=o/r", "--merge-limit=3", `--dir=${cwd}`];
  const outside = spawnSync(process.execPath, args, { cwd, encoding: "utf8", env });
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /WORKFLOW_ID is not set/u);
  assert.deepEqual([existsSync(join(cwd, "pick.json")), existsSync(join(cwd, "route.json"))], [false, false]);
  const unknown = spawnSync(process.execPath, [PBI, "pick", "--queue=ship"], { cwd, encoding: "utf8", env });
  assert.match(unknown.stderr, /unknown queue ship/u);
});

// Two Todo roots ready for build, one Backlog root for refinement, and an
// In Progress root the merge queue does not hold.
const gateGroup = (rootIssueNumber, kind, status) => ({
  rootIssueNumber,
  order: rootIssueNumber,
  kind,
  status,
  projectStatus: status,
  reasons: [],
  unfinishedBranch: false,
  openPullRequest: false,
});
const gateQueue = {
  groups: [gateGroup(1, "eligible", "Todo"), gateGroup(2, "eligible", "Todo"), gateGroup(3, "eligible", "Backlog"), gateGroup(4, "in-progress", "In Progress")],
  missingEvidence: [],
};
const gateRead = (preview, todoLimit, mergeLimit = null) => ({ classified: gateQueue, verdicts: new Map(), held: new Map(), preview, todoLimit, mergeLimit });

test("pickFrom keeps the refine queue idle at todo_limit ready Todo roots, a pick-only run too", () => {
  for (const preview of [false, true]) {
    const gated = pickFrom("refine", gateRead(preview, 2));
    assert.deepEqual([gated.state, gated.issue], ["idle", null]);
    assert.match(gated.reason, /^Todo roots ready for the build queue: 2 of 2 in Todo .*at or above todo_limit 2;/u);
  }
  assert.deepEqual(pickFrom("refine", gateRead(false, 3)), { state: "picked", issue: 3, reason: "Backlog" });
  assert.deepEqual(pickFrom("refine", gateRead(true, 3)), { state: "preview", issue: 3, reason: "Backlog" });
});

test("pickFrom never gates the merge queue, and resumes the build queue's In Progress root at merge_limit", () => {
  const build = pickFrom("build", gateRead(false, null, 1));
  assert.deepEqual([build.state, build.issue], ["picked", 4]);
  assert.deepEqual(pickFrom("merge", gateRead(false, null)), { state: "idle", issue: null, reason: "no root waits for the merge queue" });
});

// #4 has its open pull request, so it waits for the merge queue, and only the
// two Todo roots are left for the build queue.
test("pickFrom starts no Todo root while merge_limit roots wait for the merge queue, a pick-only run too", () => {
  const merging = { ...gateRead(false, null), verdicts: new Map([[4, { ready: true, reason: "#40 is open" }]]) };
  for (const preview of [false, true]) {
    const gated = pickFrom("build", { ...merging, preview, mergeLimit: 1 });
    assert.deepEqual([gated.state, gated.issue], ["idle", null]);
    assert.match(gated.reason, /^Todo roots wait while 1 roots with an open pull request wait for the merge queue, at or above merge_limit 1;/u);
  }
  assert.deepEqual(pickFrom("build", { ...merging, mergeLimit: 2 }), { state: "picked", issue: 1, reason: "Todo" });
});

// A root this run already took and that came back (#3 left refinement held
// and an answer sent it back) waits for the next run, whose step history
// starts empty. Another root still goes first.
test("pickFrom passes over the roots this run already took, and says so when only those are left", () => {
  const refine = pickFrom("refine", { ...gateRead(false, 3), earlier: [3] });
  assert.deepEqual(refine, {
    state: "idle",
    issue: null,
    reason: "#3 came back to the refine queue after this run took it, so the queue's next run takes it",
  });
  const twoBacklog = { ...gateQueue, groups: [...gateQueue.groups, gateGroup(5, "eligible", "Backlog")] };
  const next = pickFrom("refine", { ...gateRead(false, 3), classified: twoBacklog, earlier: [3] });
  assert.deepEqual(next, { state: "picked", issue: 5, reason: "Backlog" });
});

test("pick wants --todo-limit from the refine queue alone and --merge-limit from the build queue alone", (t) => {
  const cwd = scratch(t, "pbi-pick-limit-");
  const pickWith = (...args) => spawnSync(process.execPath, [PBI, "pick", ...args, `--dir=${cwd}`], { cwd, encoding: "utf8" });
  assert.match(pickWith("--queue=refine").stderr, /--todo-limit must be a whole number above 0, not undefined/u);
  assert.match(pickWith("--queue=refine", "--todo-limit=0").stderr, /--todo-limit must be a whole number above 0, not 0/u);
  assert.match(pickWith("--queue=refine", "--todo-limit=eight").stderr, /--todo-limit must be a whole number above 0, not eight/u);
  assert.match(pickWith("--queue=build", "--merge-limit=3", "--todo-limit=8").stderr, /--todo-limit is the refine queue's alone, not the build queue's/u);
  assert.match(pickWith("--queue=build").stderr, /--merge-limit must be a whole number above 0, not undefined/u);
  assert.match(pickWith("--queue=build", "--merge-limit=0").stderr, /--merge-limit must be a whole number above 0, not 0/u);
  assert.match(pickWith("--queue=merge", "--merge-limit=3").stderr, /--merge-limit is the build queue's alone, not the merge queue's/u);
  assert.match(pickWith("--queue=refine", "--todo-limit=8", "--merge-limit=3").stderr, /--merge-limit is the build queue's alone, not the refine queue's/u);
});

// Root 3 waits in Backlog, so the refine queue's route sends it to refinement
// and reads the owner's pending answer for that stage.
const routeIn = (t, answerOf) => {
  const dir = scratch(t, "pbi-route-");
  const args = { queue: "refine", repository: "o/r", dir, issue: "3", history: join(dir, "history.json") };
  return routeOf(args, { queueOf: () => ({ classified: gateQueue, verdicts: new Map() }), answerOf });
};
const ghFailure = (stderr) => Object.assign(new Error(`gh api --paginate repos/o/r/issues/3/comments?per_page=100 failed: ${stderr}`), { stderr });

test("route carries the owner's pending answer to the stage it runs", (t) => {
  const routed = routeIn(t, () => ({ id: 9, note: "The workflow asked the owner: Keep it? The owner answered: Yes." }));

  assert.deepEqual([routed.action, routed.issue, routed.answer], ["refine", 3, 9]);
  assert.match(routed.note, /The owner answered: Yes\./u);
});

test("route stops with the root still in its queue when GitHub answers 404 for its comments", (t) => {
  const routed = routeIn(t, () => {
    throw ghFailure("gh: Not Found (HTTP 404)\n");
  });

  assert.deepEqual([routed.action, routed.issue, routed.at], ["stop", 3, "refine"]);
  assert.match(routed.reason, /GitHub answered 404 for #3's comments .*Not Found \(HTTP 404\).*the next run reads it again/u);
  assert.deepEqual(Object.keys(routed).sort(), ["action", "at", "issue", "reason"]);
});

test("route still fails on a 500, or any other failed read of the answer", (t) => {
  assert.throws(
    () =>
      routeIn(t, () => {
        throw ghFailure("gh: Server Error (HTTP 500)\n");
      }),
    /failed: gh: Server Error \(HTTP 500\)/u,
  );
  assert.throws(
    () =>
      routeIn(t, () => {
        throw new Error("pendingAnswer read a comment that says HTTP 404");
      }),
    /says HTTP 404/u,
  );
});
