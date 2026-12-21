// What deps.mjs takes for a tree that matches its lockfile, so that it
// installs nothing: one npm made with less than the lockfile lists, or for a
// lockfile that changed in nothing that is installed.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, initRepo } from "../../archon-shared/scripts/testing.mjs";
import { installDependencies } from "./deps.mjs";
import { npm, offline, pack, pinDep, twoLocks } from "./testing/deps-lockfiles.mjs";
import { fakeNpm, IGNORED, repoWith } from "./testing/deps-repo.mjs";

const install = (repo) => installDependencies({ repo });

test("a new version of the project itself installs nothing", (t) => {
  const repo = twoLocks(t);
  install(repo);
  pinDep(t, repo, { dep: "1.0.0", version: "1.0.1" });
  assert.equal(install(repo).state, "skipped");
});

test("an optional package for another platform installs nothing", (t) => {
  offline(t);
  const repo = initRepo(t, "deps-optional-");
  const other = { name: "elsewhere", version: "1.0.0", os: ["aix"] };
  const file = pack(t, join(repo, "vendor"), other);
  const optionalDependencies = { elsewhere: `file:vendor/${file}` };
  pinDep(t, repo, { dep: "1.0.0", optionalDependencies });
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
