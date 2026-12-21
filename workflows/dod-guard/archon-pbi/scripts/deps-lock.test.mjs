// deps.mjs installs again when node_modules came from another lockfile than
// the checkout holds, and only then. These run the real npm, offline, on
// packages packed in temporary folders.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo } from "../../archon-shared/scripts/testing.mjs";
import { installDependencies } from "./deps.mjs";
import {
  fakeNpm,
  IGNORED,
  installedVersion,
  npm,
  offline,
  pack,
  pinDep,
  repoWith,
} from "./testing/deps-repo.mjs";

// A repository whose main pins dep 1.0.0 and whose branch `next` pins 2.0.0,
// checked out on main with no node_modules.
function twoLocks(t) {
  offline(t);
  const repo = initRepo(t, "deps-lock-");
  pinDep(t, repo, "1.0.0");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "next"]);
  pinDep(t, repo, "2.0.0");
  commitAll(repo);
  git(repo, ["switch", "-q", "-"]);
  return repo;
}

const install = (repo) => installDependencies({ repo });
const treeAgrees = (repo) => npm(repo, "ls --all").status === 0;

test("a switch to another lockfile reinstalls from it", (t) => {
  const repo = twoLocks(t);
  assert.equal(install(repo).state, "installed");
  git(repo, ["switch", "-q", "next"]);
  assert.equal(treeAgrees(repo), false);

  assert.equal(install(repo).state, "installed");
  assert.equal(installedVersion(repo), "2.0.0");
  assert.equal(treeAgrees(repo), true);
  assert.equal(git(repo, ["status", "--porcelain", "-uall"]), "");
});

test("a tree that npm ci made from another lockfile is replaced", (t) => {
  const repo = twoLocks(t);
  assert.equal(npm(repo, "ci").status, 0);
  git(repo, ["switch", "-q", "next"]);
  assert.equal(install(repo).state, "installed");
  assert.equal(installedVersion(repo), "2.0.0");
  assert.equal(treeAgrees(repo), true);
});

test("a tree that matches the lockfile is left, and said so", (t) => {
  const repo = twoLocks(t);
  install(repo);
  const again = install(repo);
  assert.equal(again.state, "skipped");
  assert.match(again.reason, /already installed from package-lock\.json/u);

  git(repo, ["switch", "-q", "-c", "same-lock"]);
  writeFileSync(join(repo, "note.txt"), "no dependency change\n");
  commitAll(repo);
  assert.equal(install(repo).state, "skipped");

  assert.equal(npm(repo, "ci").status, 0);
  assert.equal(install(repo).state, "skipped");
});

test("a package a session added with npm install is left in place", (t) => {
  const repo = twoLocks(t);
  install(repo);
  const file = pack(t, join(repo, "vendor"), { name: "more", version: "1.0.0" });
  assert.equal(npm(repo, `install ./vendor/${file}`).status, 0);
  assert.equal(install(repo).state, "skipped");
});

test("a new version of the project itself installs nothing", (t) => {
  const repo = twoLocks(t);
  install(repo);
  pinDep(t, repo, "1.0.0", { version: "1.0.1" });
  assert.equal(install(repo).state, "skipped");
});

test("an optional package for another platform installs nothing", (t) => {
  offline(t);
  const repo = initRepo(t, "deps-optional-");
  const other = { name: "elsewhere", version: "1.0.0", os: ["aix"] };
  const file = pack(t, join(repo, "vendor"), other);
  const optionalDependencies = { elsewhere: `file:vendor/${file}` };
  pinDep(t, repo, "1.0.0", { optionalDependencies });
  commitAll(repo);
  assert.equal(install(repo).state, "installed");
  assert.equal(install(repo).state, "skipped");
  assert.equal(npm(repo, "ci").status, 0);
  assert.equal(install(repo).state, "skipped");
});

test("an npm 6 lockfile installs once", (t) => {
  const lock = { lockfileVersion: 1, dependencies: { pkg: { version: "1.0.0" } } };
  const files = { "package.json": "{}\n", "package-lock.json": JSON.stringify(lock) };
  const repo = repoWith(t, { ...files, ...IGNORED });
  const calls = [];
  const run = fakeNpm(calls);
  assert.equal(installDependencies({ repo, run }).state, "installed");
  assert.equal(installDependencies({ repo, run }).state, "skipped");
  assert.equal(calls.length, 1);
});
