// A pbi task's first check finds the project's dependencies: the real npm
// runs in a new worktree of an npm repository, and pbi-task.yaml runs that
// install before any session. The repository's one dependency is a local
// folder, so no test reaches a registry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  commitAll,
  git,
  initRepo,
  scratch,
} from "../../archon-shared/scripts/testing.mjs";
import { installDependencies } from "./deps.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const TASK = join(PACK, "archon-pbi-task", "pbi-task.yaml");
const FILES = {
  ".gitignore": "node_modules/\n",
  "package.json": JSON.stringify({
    name: "app",
    version: "1.0.0",
    private: true,
    dependencies: { dep: "file:vendor/dep" },
  }),
  "vendor/dep/package.json": '{ "name": "dep", "version": "1.0.0" }',
  "vendor/dep/index.js": "module.exports = 42;\n",
};
const LOAD = ["-e", "console.log(require('dep'))"];

// A committed npm repository with a lockfile, and a new worktree of it, which
// holds only what git tracks.
function newWorktree(t) {
  const repo = initRepo(t, "deps-npm-");
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  const lock = ["install", "--package-lock-only", "--no-audit", "--no-fund"];
  const made = spawnSync(`npm ${lock.join(" ")}`, { cwd: repo, shell: true });
  assert.equal(made.status, 0, String(made.stderr));
  commitAll(repo);
  const path = join(scratch(t, "deps-npm-wt-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "task", path]);
  return path;
}

function offline(t) {
  const saved = process.env.npm_config_offline;
  process.env.npm_config_offline = "true";
  t.after(() => {
    if (saved === undefined) delete process.env.npm_config_offline;
    else process.env.npm_config_offline = saved;
  });
}

test("a new worktree finds its dependencies after the install", (t) => {
  offline(t);
  const worktree = newWorktree(t);
  const before = spawnSync("node", LOAD, { cwd: worktree, encoding: "utf8" });
  assert.notEqual(before.status, 0);
  assert.match(before.stderr, /Cannot find module 'dep'/u);

  assert.equal(installDependencies({ repo: worktree }).state, "installed");

  const after = spawnSync("node", LOAD, { cwd: worktree, encoding: "utf8" });
  assert.equal(after.stdout.trim(), "42", after.stderr);
  assert.equal(git(worktree, ["status", "--porcelain", "-uall"]), "");
});

// The lines of node `id` in a workflow's text, up to the next node.
function nodeOf(text, id) {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  const isNext = (line, at) => at > start && /^ {2}- id: /u.test(line);
  const end = lines.findIndex(isNext);
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

test("pbi-task installs before every task session and the attempt", () => {
  const text = readFileSync(TASK, "utf8");
  const deps = nodeOf(text, "deps");
  assert.match(deps, /depends_on: \[next\]/u);
  assert.match(deps, /when: "\$next\.output\.state == 'run'"/u);
  assert.match(deps, /deps\.mjs" install --repo="\$\(pwd\)"/u);
  for (const id of ["task-small", "task-medium", "task-large"]) {
    assert.match(nodeOf(text, id), /depends_on: \[next, deps\]/u, id);
  }
  const attempt = nodeOf(text, "attempt");
  assert.match(attempt, /depends_on: \[next, deps, task-small/u);
});
