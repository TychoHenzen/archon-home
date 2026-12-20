import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addAssets, commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { NO_WORKTREE, setupError } from "../../archon-shared/scripts/worker.mjs";
import { discardWorktree, setupDone, startWorker, workerBranch } from "./work.mjs";
import { workOutput } from "./work-output.mjs";

const TIMEOUT = "**Error:** Timed out creating workspace. Git repository may be slow or unavailable.";
const SUBMODULE =
  "**Error:** Submodule initialization failed. Check credentials and network access to submodule remotes, " +
  "or set `worktree.initSubmodules: false` in `.archon/config.yaml` to opt out if submodules are not needed for " +
  "your workflows.";
const NO_SPACE = "**Error:** No disk space available for new workspace.";

const failed = (error) => ({
  status: "failed",
  working_path: null,
  nodes: [],
  metadata: { error, stop_reason: { reason: "launch_failed" } },
});
const building = { status: "running", working_path: null, nodes: [] };
const working = { status: "running", working_path: "C:/w/task-x", nodes: [{ nodeId: "preflight", state: "running" }] };

// A queue's tick starts its worker with Archon, and Archon builds the worker's
// worktree. These are the tests' stand-ins for Archon's answers, one record
// per poll, and for git.
function fakes({ records, discard = () => "" }) {
  const calls = { started: [], discarded: [], abandoned: [], slept: 0 };
  let clock = 0;
  const deps = {
    start: (...args) => {
      calls.started.push(args);
      return "worker-1";
    },
    get: () => records[Math.min(calls.slept, records.length - 1)],
    sleep: () => {
      calls.slept += 1;
      clock += 5000;
    },
    now: () => clock,
    discard: (options) => {
      calls.discarded.push(options);
      return discard(options);
    },
    abandon: (folder, run) => calls.abandoned.push([folder, run]),
  };
  return { calls, deps };
}

const tick = {
  worker: "pbi-build-work",
  tick: "93027d50-31ef-4748-a98b-594278ba1d41",
  issue: 12,
  inputs: ["flow=spec"],
  folder: "C:/repo",
};

test("setupError names only the errors that give up a tick", () => {
  assert.equal(setupError(TIMEOUT), "Timed out creating workspace. Git repository may be slow or unavailable.");
  assert.match(setupError(SUBMODULE), /^Submodule initialization failed\. Check credentials and network access/u);
  assert.equal(setupError(NO_SPACE), "");
  assert.equal(setupError(""), "");
  assert.equal(setupError(undefined), "");
});

test("setupDone reads a worktree path or a started node, not a run that is still building", () => {
  assert.equal(setupDone(building), false);
  assert.equal(setupDone(working), true);
  assert.equal(setupDone({ status: "running", working_path: null, nodes: [{ nodeId: "a", state: "pending" }] }), false);
  assert.equal(setupDone({ status: "running", working_path: null, nodes: [{ nodeId: "a", state: "completed" }] }), true);
});

// E1: a tick that finds no work never calls startWorker, so no worktree is
// asked for; what makes it so is the workflow's `worktree.enabled: false` and
// the pick's `when`, which workflow.test.mjs reads. Here: a started worker is
// named after the tick, so its worktree can be found by its branch.
test("the worker's branch is named after the tick and the worker", () => {
  assert.equal(workerBranch("pbi-build-work", "93027d50-31ef-4748-a98b-594278ba1d41"), "archon/task-pbi-build-work-93027d50");
});

test("a worker whose worktree is built is started and the tick goes on", () => {
  const { calls, deps } = fakes({ records: [building, working] });
  const result = startWorker(tick, deps);
  assert.deepEqual([result.outcome, result.run], ["started", "worker-1"]);
  const [workflow, inputs, folder, extra] = calls.started[0];
  assert.equal(workflow, "pbi-build-work");
  assert.deepEqual(inputs, ["flow=spec"]);
  assert.equal(folder, "C:/repo");
  assert.deepEqual(extra, ["--branch", "archon/task-pbi-build-work-93027d50"]);
  assert.deepEqual(calls.discarded, []);
});

// E2: Archon's workspace timeout ends the tick completed, names the error,
// leaves the issue alone and leaves no half-built worktree.
test("a worktree build that times out gives up the tick and removes what was half built", () => {
  const { calls, deps } = fakes({
    records: [building, failed(TIMEOUT)],
    discard: () => "The half-built worktree C:/w/task-x was removed.",
  });
  const result = startWorker(tick, deps);
  assert.equal(result.outcome, "gave-up");
  assert.equal(result.error, "Timed out creating workspace. Git repository may be slow or unavailable.");
  assert.equal(result.run, "worker-1");
  assert.match(result.reason, new RegExp(`^${NO_WORKTREE} \\(Timed out creating workspace`, "u"));
  assert.match(result.reason, /#12, the root it chose, stays as it was/u);
  assert.match(result.reason, /half-built worktree C:\/w\/task-x was removed/u);
  assert.deepEqual(calls.discarded, [{ repo: "C:/repo", branch: "archon/task-pbi-build-work-93027d50" }]);
});

// E3: a submodule checkout that fails does the same.
test("a submodule checkout that fails gives up the tick the same way", () => {
  const { calls, deps } = fakes({ records: [failed(SUBMODULE)] });
  const result = startWorker(tick, deps);
  assert.equal(result.outcome, "gave-up");
  assert.match(result.reason, /Submodule initialization failed\. Check credentials and network access/u);
  assert.equal(calls.discarded.length, 1);
});

test("any other worktree failure still fails the run, so the owner acts", () => {
  const { calls, deps } = fakes({ records: [failed(NO_SPACE)] });
  assert.throws(() => startWorker(tick, deps), /worker run worker-1 failed before its first node: .*No disk space available/u);
  assert.deepEqual(calls.discarded, []);
});

test("a worker still building at the confirm deadline is left to the next tick to find live", () => {
  const { deps } = fakes({ records: [building] });
  const result = startWorker({ ...tick, confirmMs: 20_000 }, deps);
  assert.equal(result.outcome, "started");
  assert.equal(result.pending, true);
});

test("a worker that failed after its nodes started is the worker's failure, not a give-up", () => {
  const late = { status: "failed", working_path: "C:/w/task-x", nodes: [{ nodeId: "preflight", state: "failed" }], metadata: { error: TIMEOUT } };
  const { calls, deps } = fakes({ records: [late] });
  assert.equal(startWorker(tick, deps).outcome, "started");
  assert.deepEqual(calls.discarded, []);
});

// --- Removing a half-built worktree against real git ---

// A repository whose first commit is on its origin, as the base of any worker's
// branch is, so only a commit made on the branch itself is on no remote.
function withOrigin(t) {
  const repo = initRepo(t, "repo-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  const origin = scratch(t, "origin-");
  git(origin, ["init", "-q", "--bare"]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "origin", "HEAD"]);
  git(repo, ["fetch", "-q", "origin"]);
  return repo;
}

function halfBuilt(t, branch) {
  const repo = withOrigin(t);
  const worktrees = scratch(t, "worktrees-");
  const path = join(worktrees, "task-x");
  git(repo, ["worktree", "add", "-q", "-b", branch, path]);
  // Archon locks the worktree while it builds it and never unlocks it when
  // the build fails.
  git(repo, ["worktree", "lock", path]);
  mkdirSync(join(path, "Assets"), { recursive: true });
  writeFileSync(join(path, "Assets", "half.bin"), "partial");
  return { repo, path };
}

test("discardWorktree removes a locked half-built worktree and its branch", (t) => {
  const branch = "archon/task-pbi-build-work-93027d50";
  const { repo, path } = halfBuilt(t, branch);
  const said = discardWorktree({ repo, branch });
  assert.match(said, /half-built worktree .*task-x was removed/u);
  assert.equal(existsSync(path), false);
  assert.doesNotMatch(git(repo, ["worktree", "list", "--porcelain"]), /task-x/u);
  assert.equal(git(repo, ["branch", "--list", branch]), "");
});

test("discardWorktree keeps a worktree whose branch holds a commit on no remote", (t) => {
  const branch = "archon/task-pbi-build-work-93027d50";
  const { repo, path } = halfBuilt(t, branch);
  writeFileSync(join(path, "b.txt"), "two\n");
  git(path, ["add", "b.txt"]);
  git(path, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "work"]);
  const said = discardWorktree({ repo, branch });
  assert.match(said, /stays at .*task-x/u);
  assert.match(said, /1 commit\(s\) on no remote/u);
  assert.equal(existsSync(path), true);
});

test("discardWorktree has nothing to say when Archon left nothing behind", (t) => {
  const repo = withOrigin(t);
  assert.equal(discardWorktree({ repo, branch: "archon/task-pbi-build-work-93027d50" }), "No half-built worktree was left behind.");
});

// git refuses to remove a worktree that holds submodules however often it is
// forced, and a build that failed at its submodules leaves them there.
test("discardWorktree removes a locked worktree whose submodule was checked out", (t) => {
  const repo = withOrigin(t);
  addAssets(t, repo);
  git(repo, ["push", "-q", "origin", "HEAD"]);
  git(repo, ["fetch", "-q", "origin"]);
  const branch = "archon/task-pbi-build-work-93027d50";
  const path = join(scratch(t, "worktrees-"), "task-x");
  git(repo, ["worktree", "add", "-q", "-b", branch, path]);
  git(path, ["submodule", "update", "--init", "--recursive", "-q"]);
  git(repo, ["worktree", "lock", path]);
  assert.equal(existsSync(join(path, "Assets", "a.txt")), true);
  const said = discardWorktree({ repo, branch });
  assert.match(said, /half-built worktree .*task-x was removed/u);
  assert.equal(existsSync(path), false);
  assert.doesNotMatch(git(repo, ["worktree", "list", "--porcelain"]), /task-x/u);
  assert.equal(git(repo, ["branch", "--list", branch]), "");
});

test("a build that lost its connection gives up the tick and leaves no failed run to answer", () => {
  const error =
    "Detached run failed to start: Cannot read origin/master, the base branch this run's definitions come from: " +
    "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com";
  const { calls, deps } = fakes({ records: [failed(error)] });
  const result = startWorker(tick, deps);
  assert.equal(result.outcome, "gave-up");
  assert.match(result.reason, /Could not resolve host/u);
  assert.deepEqual(calls.abandoned, [["C:/repo", "worker-1"]]);
});

const SILENT_FETCH =
  "Cannot read origin/master, the base branch this run's definitions come from: Command failed: " +
  "git -C C:/repo fetch origin +refs/heads/master:refs/remotes/origin/master";
const REPO = "https://github.com/o/r.git/";
const NOT_FOUND = `${SILENT_FETCH}\nremote: Repository not found.\nfatal: repository '${REPO}' not found`;
const LOGIN = `${SILENT_FETCH}\nfatal: Authentication failed for '${REPO}'`;
const OFFLINE = `${SILENT_FETCH}\nfatal: unable to access '${REPO}': Could not resolve host: github.com`;

// What startRun throws when `archon workflow run` refuses a start.
const refusing = (text) => ({
  ...fakes({ records: [building] }).deps,
  start: () => {
    throw new Error(`archon would not start pbi-build-work: ${text}`);
  },
});

test("setupError gives up a base-branch fetch that ended with no word from git", () => {
  assert.equal(setupError(SILENT_FETCH), SILENT_FETCH);
  assert.equal(setupError(`**Error:** Detached run failed to start: ${SILENT_FETCH}\r\n`).startsWith("Detached"), true);
  assert.equal(setupError(NOT_FOUND), "");
  assert.equal(setupError(LOGIN), "");
  assert.match(setupError(OFFLINE), /^Cannot read origin\/master/u);
});

// E1: a worker whose base-branch fetch failed silently gives up the tick, and
// the worker run is abandoned.
test("a worker whose base-branch fetch failed with no git output gives up the tick and is abandoned", () => {
  const { calls, deps } = fakes({ records: [failed(SILENT_FETCH)] });
  const result = startWorker(tick, deps);
  assert.equal(result.outcome, "gave-up");
  assert.equal(result.run, "worker-1");
  assert.match(result.reason, new RegExp(`^${NO_WORKTREE} \\(Cannot read origin/master`, "u"));
  assert.match(result.reason, /#12, the root it chose, stays as it was/u);
  assert.deepEqual(calls.abandoned, [["C:/repo", "worker-1"]]);
});

// E2: a start Archon refused with that error gives up the tick.
test("a start Archon refused over a silent base-branch fetch gives up the tick", () => {
  const result = startWorker({ ...tick, issue: 591 }, refusing(SILENT_FETCH));
  assert.equal(result.outcome, "gave-up");
  assert.equal(result.run, null);
  assert.match(result.reason, new RegExp(`^${NO_WORKTREE} \\(Cannot read origin/master`, "u"));
  assert.match(result.reason, /#591, the root it chose, stays as it was/u);
});

// Every queue's work node declares `run` a required string, and a refused start
// has no run, so the node must still print a string for it.
test("the work node prints a string run for a start Archon refused", () => {
  const result = startWorker({ ...tick, issue: 591 }, refusing(SILENT_FETCH));
  const printed = JSON.parse(workOutput(result, 591));
  assert.equal(printed.outcome, "gave-up");
  assert.equal(printed.run, "");
  assert.equal(typeof printed.reason, "string");
});

// E3: a start Archon refused over a lost connection gives up the tick.
test("a start Archon refused over a lost connection gives up the tick", () => {
  const text = "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com";
  const result = startWorker(tick, refusing(text));
  assert.equal(result.outcome, "gave-up");
  assert.match(result.reason, new RegExp(`^${NO_WORKTREE} \\(fatal: unable to access .*Could not resolve host`, "u"));
});

test("a fetch error with a reason other than a lost connection still fails the tick on both paths", () => {
  for (const text of [NOT_FOUND, LOGIN]) {
    const { calls, deps } = fakes({ records: [failed(text)] });
    assert.throws(() => startWorker(tick, deps), /failed before its first node/u);
    assert.deepEqual(calls.abandoned, []);
    assert.throws(() => startWorker(tick, refusing(text)), /archon would not start pbi-build-work/u);
  }
});

test("a worker that failed with git's own connection words gives up the tick and is abandoned", () => {
  const { calls, deps } = fakes({ records: [failed(OFFLINE)] });
  const result = startWorker(tick, deps);
  assert.equal(result.outcome, "gave-up");
  assert.match(result.reason, /^This tick's worktree could not be built \(/u);
  assert.deepEqual(calls.abandoned, [["C:/repo", "worker-1"]]);
});
