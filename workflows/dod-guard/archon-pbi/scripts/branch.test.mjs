// An issue branch that a stage left with commits GitHub lacks (#111): settle
// puts them on GitHub, and the switch to the branch pushes what an earlier
// run stranded, or keeps it on a kept/ branch when GitHub's copy moved too.
// "GitHub" here is a bare repository that refuses every update that is not
// a fast-forward, so a force-push anywhere fails the test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { keptName, publishBranch } from "./branch.mjs";

const BRANCH = "codex/3-fix-the-queue";
const BRANCH_CLI = fileURLToPath(new URL("./branch.mjs", import.meta.url));
const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));

// A checkout on the issue branch, which GitHub holds level with it, as it
// holds a pull request's branch.
function issueBranch(t) {
  const holder = scratch(t, "branch-origin-");
  const origin = join(holder, "origin.git");
  git(holder, ["init", "-q", "--bare", "origin.git"]);
  git(origin, ["config", "receive.denyNonFastForwards", "true"]);
  const repo = initRepo(t, "branch-repo-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  const base = git(repo, ["branch", "--show-current"]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "-u", "origin", base]);
  git(repo, ["switch", "-q", "-c", BRANCH]);
  git(repo, ["push", "-q", "-u", "origin", BRANCH]);
  return { repo, origin, base };
}

// Commits a new file in `repo` and returns the commit.
function commitFile(repo, name, message = `Add ${name} (#3)`) {
  writeFileSync(join(repo, name), `${name}\n`);
  commitAll(repo, message);
  return git(repo, ["rev-parse", "HEAD"]);
}

// A commit that reaches GitHub's copy of the branch from somewhere else, as
// when GitHub merges the base into it. Returns that commit.
function movedOnGitHub(t, origin) {
  const other = scratch(t, "branch-other-");
  git(other, ["clone", "-q", "--branch", BRANCH, origin, "."]);
  git(other, ["config", "user.name", "t"]);
  git(other, ["config", "user.email", "t@example.invalid"]);
  const sha = commitFile(other, "base.txt", "Merge main into the branch");
  git(other, ["push", "-q", "origin", BRANCH]);
  return sha;
}

const onGitHub = (origin, ref) => git(origin, ["rev-parse", "--verify", "-q", ref]);

function checkout(repo) {
  const args = [BRANCH_CLI, "checkout", `--branch=${BRANCH}`, "--issue=3", `--repo=${repo}`];
  return spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8" });
}

function switched(repo) {
  const result = checkout(repo);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// The joined step settle reads, for a fix-pr-review pass that stopped.
function stoppedFix(t, env = {}) {
  const dir = scratch(t, "branch-settle-");
  const step = join(dir, "step.json");
  const pick = { owner: "fix-pr-review", issue: 3, branch: BRANCH, blocked: "", unblocks_when: "" };
  const fix = { outcome: "blocked", blocked: "The merge of main conflicts in a.txt.", unblocks_when: "u", summary: "s" };
  writeFileSync(step, JSON.stringify({ pick, fix }));
  return (repo) => {
    const flags = [`--step=${step}`, `--history=${join(dir, "history.json")}`, "--repository=o/r", `--repo=${repo}`];
    const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...rest } = process.env;
    const result = spawnSync(process.execPath, [PBI, "settle", "--queue=merge", ...flags], {
      cwd: repo,
      encoding: "utf8",
      env: { ...rest, ...env },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
}

test("E1: a stopped stage's 3 unpushed commits reach GitHub, and the next stage starts from them", (t) => {
  const { repo, origin } = issueBranch(t);
  const settle = stoppedFix(t);
  const fixes = ["one.txt", "two.txt", "three.txt"].map((name) => commitFile(repo, name));
  const settled = settle(repo);
  assert.equal(onGitHub(origin, BRANCH), fixes[2]);
  assert.deepEqual([settled.decision, settled.blocked], ["resolve", "The merge of main conflicts in a.txt."]);
  assert.equal(settled.published, `3 commits only the local ${BRANCH} held went to GitHub, which now ends at ${fixes[2]}.`);
  git(repo, ["switch", "-q", "--detach"]);
  const next = switched(repo);
  assert.deepEqual([next.head, next.pushed, next.kept], [fixes[2], 0, ""]);
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
});

// Archon runs a step the provider's limit cut off again at the reset, from
// GitHub's copy of the branch, so its commits must be there first.
test("E1: a stage the usage limit stopped has its commits on GitHub before Archon runs it again", (t) => {
  const { repo, origin } = issueBranch(t);
  const logs = scratch(t, "branch-logs-");
  const failure = { class: "quota_exhausted", resetAt: "2026-11-23T19:10:00.000Z", evidence: "out of credits" };
  const line = { type: "node_error", step: "root__fix", execution: { lifecycle: { status: "failed", providerFailure: failure } } };
  writeFileSync(join(logs, "run-1.jsonl"), `${JSON.stringify(line)}\n`);
  const fix = commitFile(repo, "one.txt");
  const settled = stoppedFix(t, { LOG_DIR: logs, WORKFLOW_ID: "run-1" })(repo);
  assert.match(settled.waiting, /^root__fix hit the provider's usage or rate limit/u);
  assert.equal(onGitHub(origin, BRANCH), fix);
});

test("E2: a clean branch 1 commit ahead of GitHub is pushed, and the switch to it succeeds", (t) => {
  const { repo, origin } = issueBranch(t);
  const stranded = commitFile(repo, "merge.txt", "Merge main into the branch");
  git(repo, ["switch", "-q", "--detach"]);
  const result = checkout(repo);
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.deepEqual([out.head, out.pushed, out.kept], [stranded, 1, ""]);
  assert.equal(onGitHub(origin, BRANCH), stranded);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), stranded);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});

test("E3: a diverged branch's local commit goes to a kept/ branch the output names, and the stage starts from GitHub's", (t) => {
  const { repo, origin } = issueBranch(t);
  const local = commitFile(repo, "local.txt");
  git(repo, ["switch", "-q", "--detach"]);
  const remote = movedOnGitHub(t, origin);
  const result = checkout(repo);
  assert.equal(result.status, 0, result.stderr);
  const kept = keptName(3, local);
  assert.equal(kept, `kept/3-${local.slice(0, 12)}`);
  assert.ok(result.stdout.includes(kept) && result.stdout.includes(local), result.stdout);
  const out = JSON.parse(result.stdout);
  assert.deepEqual([out.head, out.pushed, out.kept], [remote, 0, kept]);
  assert.equal(
    out.note,
    `${BRANCH} and GitHub's copy had both moved, so its local commits are kept as ${local} on ${kept}, ` +
      `and ${BRANCH} now starts from GitHub's ${remote}.`,
  );
  assert.equal(onGitHub(origin, kept), local);
  assert.equal(onGitHub(origin, BRANCH), remote);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), remote);
});

test("E3 at a stop: settle keeps the commits on a kept/ branch and leaves GitHub's branch as it was", (t) => {
  const { repo, origin } = issueBranch(t);
  const local = commitFile(repo, "local.txt");
  const remote = movedOnGitHub(t, origin);
  stoppedFix(t)(repo);
  assert.equal(onGitHub(origin, keptName(3, local)), local);
  assert.equal(onGitHub(origin, BRANCH), remote);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), local);
});

test("Keeps: a local branch behind GitHub's still fast-forwards", (t) => {
  const { repo, origin } = issueBranch(t);
  git(repo, ["switch", "-q", "--detach"]);
  const remote = movedOnGitHub(t, origin);
  const out = switched(repo);
  assert.deepEqual([out.head, out.pushed, out.kept, out.note], [remote, 0, "", ""]);
  assert.equal(git(repo, ["rev-parse", BRANCH]), remote);
});

test("Keeps: a branch this checkout never had is checked out from GitHub's copy", (t) => {
  const { repo, origin, base } = issueBranch(t);
  git(repo, ["switch", "-q", base]);
  git(repo, ["branch", "-q", "-D", BRANCH]);
  const out = switched(repo);
  assert.deepEqual([out.head, out.pushed, out.kept], [onGitHub(origin, BRANCH), 0, ""]);
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
});

test("Keeps: the switch refuses a checkout with uncommitted paths and leaves them in place", (t) => {
  const { repo, base } = issueBranch(t);
  git(repo, ["switch", "-q", base]);
  writeFileSync(join(repo, "stray.txt"), "x\n");
  const result = checkout(repo);
  assert.equal(result.status, 2);
  assert.match(result.stderr, new RegExp(`checkout is not clean before switching to ${BRANCH}:\\n\\?\\? stray\\.txt`, "u"));
  assert.equal(git(repo, ["branch", "--show-current"]), base);
});

test("settle never brings back a branch GitHub deleted, such as a merged pull request's", (t) => {
  const { repo, origin } = issueBranch(t);
  git(origin, ["branch", "-q", "-D", BRANCH]);
  const sha = commitFile(repo, "after.txt");
  assert.deepEqual(publishBranch(repo, { branch: BRANCH, issue: 3 }), { branch: BRANCH, sha, pushed: 0, kept: "" });
  assert.equal(spawnSync("git", ["rev-parse", "--verify", "-q", BRANCH], { cwd: origin }).status, 1);
});

test("pbi-step's checkout node switches to the branch through branch.mjs", () => {
  const step = readFileSync(fileURLToPath(new URL("../../archon-pbi-step/pbi-step.yaml", import.meta.url)), "utf8");
  const text = step.replaceAll("\r\n", "\n");
  const start = text.indexOf("  - id: checkout\n");
  const node = text.slice(start, text.indexOf("  - id: ", start + 1));
  assert.match(node, /node "\$PACK_DIR\/archon-pbi\/scripts\/branch\.mjs" checkout --branch=\$pick\.output\.branch \\\n/u);
  assert.match(node, /\n\s+--issue=\$pick\.output\.issue --repo="\$\(pwd\)"\n/u);
});
