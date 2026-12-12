// deps.mjs with a stand-in for npm: which repositories it installs for and
// what it runs. deps-guards.test.mjs covers what it refuses to leave behind,
// and deps-npm.test.mjs runs the real npm in a new worktree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { installDependencies, installPlan } from "./deps.mjs";
import { fakeNpm, IGNORED, NPM, repoWith } from "./testing/deps-repo.mjs";

const DEPS = fileURLToPath(new URL("./deps.mjs", import.meta.url));
const BARE = { "package.json": "{}\n" };

test("installPlan runs npm ci on a lockfile, else npm install", (t) => {
  assert.equal(installPlan(repoWith(t, NPM)).args[0], "ci");
  const shrunk = { ...BARE, "npm-shrinkwrap.json": "{}\n" };
  assert.equal(installPlan(repoWith(t, shrunk)).args[0], "ci");
  const bare = installPlan(repoWith(t, BARE)).args;
  assert.deepEqual(bare.slice(0, 2), ["install", "--no-package-lock"]);
});

test("installPlan skips a repository that is not an npm project", (t) => {
  const plain = installPlan(repoWith(t, { "a.txt": "a\n" }));
  assert.match(plain.skip, /no package\.json/u);
  const pnpm = installPlan(repoWith(t, { ...BARE, "pnpm-lock.yaml": "\n" }));
  assert.match(pnpm.skip, /pnpm-lock\.yaml/u);
  const done = { ...NPM, "node_modules/.package-lock.json": "{}\n" };
  assert.match(installPlan(repoWith(t, done)).skip, /already installed/u);
});

test("a repository that is not an npm project runs no install", (t) => {
  const calls = [];
  const repo = repoWith(t, { "README.md": "no package.json here\n" });
  const result = installDependencies({ repo, run: fakeNpm(calls) });
  assert.equal(result.state, "skipped");
  assert.deepEqual(calls, []);
});

test("an npm project is installed once, and git status stays empty", (t) => {
  const calls = [];
  const repo = repoWith(t, { ...NPM, ...IGNORED });
  const run = fakeNpm(calls);
  assert.equal(installDependencies({ repo, run }).state, "installed");
  assert.equal(git(repo, ["status", "--porcelain", "-uall"]), "");
  assert.equal(installDependencies({ repo, run }).state, "skipped");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "ci");
});

test("the command prints one line, and skips a plain folder", (t) => {
  const args = [DEPS, "install", `--repo=${scratch(t, "deps-plain-")}`];
  const reply = spawnSync("node", args, { encoding: "utf8" });
  assert.equal(reply.status, 0, reply.stderr);
  assert.equal(JSON.parse(reply.stdout).state, "skipped");
  const missing = spawnSync("node", [DEPS, "install"], { encoding: "utf8" });
  assert.equal(missing.status, 2);
});
