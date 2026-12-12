// What deps.mjs refuses to leave behind: a node_modules that git would list,
// a changed tracked file, a failed install. Each would turn a task's
// changed-files check into a false failure, or hide a tree that cannot run
// its checks.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { installDependencies } from "./deps.mjs";
import { fakeNpm, IGNORED, NPM, repoWith } from "./testing/deps-repo.mjs";

test("node_modules that git would list is excluded locally", (t) => {
  const repo = repoWith(t, NPM);
  installDependencies({ repo, run: fakeNpm([]) });
  assert.equal(git(repo, ["status", "--porcelain", "-uall"]), "");
  const exclude = readFileSync(join(repo, ".git", "info", "exclude"), "utf8");
  assert.match(exclude, /^\/node_modules\/$/mu);
});

test("an install that edits a tracked file is refused", (t) => {
  const repo = repoWith(t, { ...NPM, ...IGNORED });
  const edit = (at) => writeFileSync(join(at, "package-lock.json"), "{ }\n");
  const run = fakeNpm([], edit);
  const lockfile = /package-lock\.json/u;
  assert.throws(() => installDependencies({ repo, run }), lockfile);
});

test("an install that adds a path git lists is refused", (t) => {
  const repo = repoWith(t, { ...NPM, ...IGNORED });
  const add = (at) => writeFileSync(join(at, "dist.js"), "built\n");
  const run = fakeNpm([], add);
  assert.throws(() => installDependencies({ repo, run }), /dist\.js/u);
});

test("a failed install stops with npm's exit code", (t) => {
  const repo = repoWith(t, NPM);
  const run = () => ({ status: 1, error: "" });
  const failure = /npm ci failed \(exit code 1\)/u;
  assert.throws(() => installDependencies({ repo, run }), failure);
});
