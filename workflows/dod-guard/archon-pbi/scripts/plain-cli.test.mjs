import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { publishBranch } from "./branch.mjs";

const CLI = fileURLToPath(new URL("./plain-cli.mjs", import.meta.url));
const BRANCH = "codex/3-tidy-the-build";

const cli = (args, cwd) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

// A checkout on the issue branch, which origin holds level with the base, and
// the state folder plain-cli's start writes.
function started(t) {
  const origin = scratch(t, "plain-origin-");
  git(origin, ["init", "-q", "--bare"]);
  const repo = initRepo(t, "plain-repo-");
  writeFileSync(join(repo, "README.md"), "boxes\n");
  commitAll(repo);
  const base = git(repo, ["branch", "--show-current"]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "-u", "origin", base]);
  git(repo, ["switch", "-q", "-c", BRANCH]);
  git(repo, ["push", "-q", "-u", "origin", BRANCH]);
  const dir = scratch(t, "plain-state-");
  writeFileSync(join(dir, "state.json"), JSON.stringify({ issue: 3, repository: "o/r", branch: BRANCH, base }));
  return { repo, dir, origin, base };
}

const finish = ({ repo, dir }) => cli(["finish", `--dir=${dir}`, `--repo=${repo}`], repo);

test("finish pushes the session's commits and says how far the branch is ahead", (t) => {
  const run = started(t);
  writeFileSync(join(run.repo, "lint.json"), "{}\n");
  commitAll(run.repo, "Add the lint config (#3)");
  const out = finish(run);
  assert.equal(out.outcome, "ready", out.blocked);
  assert.equal(out.branch, BRANCH);
  const head = git(run.repo, ["rev-parse", "HEAD"]);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), head);
  assert.match(out.summary, new RegExp(`^${BRANCH} is pushed at ${head.slice(0, 8)}, 1 commit ahead of ${run.base}\\.$`, "u"));
});

// A queue never discards dirty work: settle keeps the leftovers on the
// branch, and the next run's session starts from them.
test("finish stops on uncommitted paths and leaves them where they are", (t) => {
  const run = started(t);
  writeFileSync(join(run.repo, "half.js"), "export {};\n");
  const out = finish(run);
  assert.equal(out.outcome, "blocked");
  assert.equal(out.blocked, "#3's implementation left uncommitted paths: half.js.");
  assert.equal(existsSync(join(run.repo, "half.js")), true);
});

test("finish stops when the session committed nothing or left the branch", (t) => {
  const run = started(t);
  assert.equal(finish(run).blocked, `#3's implementation committed nothing on ${BRANCH}.`);
  git(run.repo, ["switch", "-q", "--detach"]);
  assert.equal(finish(run).blocked, `#3's implementation left the checkout on a detached HEAD, not ${BRANCH}.`);
});

// A session that commits and then stops blocked never reaches finish, and
// close leaves the branch to the next run, whose start resets it to origin
// after it puts those commits on GitHub (build-start.mjs branchFor).
test("the next start's publishBranch pushes what a stopped session committed, and keeps a diverged branch's on a kept/ branch", (t) => {
  const run = started(t);
  writeFileSync(join(run.repo, "half.js"), "export {};\n");
  commitAll(run.repo, "Half of the criteria (#3)");
  const head = git(run.repo, ["rev-parse", "HEAD"]);
  git(run.repo, ["switch", "-q", "--detach"]);
  const publish = (branch) => publishBranch(run.repo, { branch, issue: 3 });
  assert.deepEqual([publish(BRANCH).pushed, publish(BRANCH).kept], [1, ""]);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), head);
  assert.equal(publish(BRANCH).pushed, 0);
  assert.deepEqual(publish("codex/3-never-made"), { branch: "codex/3-never-made", sha: "", pushed: 0, kept: "" });

  git(run.repo, ["switch", "-q", BRANCH]);
  git(run.repo, ["reset", "-q", "--hard", run.base]);
  writeFileSync(join(run.repo, "other.js"), "export {};\n");
  commitAll(run.repo, "A different history");
  const other = git(run.repo, ["rev-parse", "HEAD"]);
  assert.deepEqual([publish(BRANCH).pushed, publish(BRANCH).kept], [0, `kept/3-${other.slice(0, 12)}`]);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), head);
  assert.equal(git(run.origin, ["rev-parse", `kept/3-${other.slice(0, 12)}`]), other);
});

test("finish reports a build whose start never ran", (t) => {
  const cwd = scratch(t, "plain-cli-");
  const out = cli(["finish", `--dir=${join(cwd, "missing")}`, `--repo=${cwd}`], cwd);
  assert.deepEqual([out.outcome, out.blocked], ["blocked", "The plain build never started."]);
});

// The dirty check runs before anything reads GitHub, so this needs no gh.
test("start stops on a dirty checkout before it claims the issue", (t) => {
  const run = started(t);
  writeFileSync(join(run.repo, "stray.txt"), "x\n");
  const out = cli(["start", "--repository=o/r", "--issue=3", `--dir=${join(run.dir, "new")}`, `--repo=${run.repo}`], run.repo);
  assert.equal(out.outcome, "blocked");
  assert.equal(out.blocked, "The run's checkout has uncommitted paths before #3's build: stray.txt.");
  assert.equal(existsSync(join(run.dir, "new", "state.json")), false);
});
