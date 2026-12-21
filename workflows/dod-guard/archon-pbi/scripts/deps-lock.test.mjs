// deps.mjs installs again when node_modules came from another lockfile than
// the checkout holds, and only then. These run the real npm, offline, on
// packages packed in temporary folders.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git } from "../../archon-shared/scripts/testing.mjs";
import { installDependencies } from "./deps.mjs";
import {
  installedVersion,
  npm,
  offline,
  pack,
  pinDep,
  twoLocks,
} from "./testing/deps-repo.mjs";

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
