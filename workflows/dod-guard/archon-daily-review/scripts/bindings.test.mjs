import assert from "node:assert/strict";
import { test } from "node:test";
import { git, initRepo } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { projectRepositories, runRepository } from "./bindings.mjs";
import { fakeRun, ok } from "./testing/fakes.mjs";
import { run } from "./testing/runs.mjs";

test("runRepository reads a run's repository from its project, else its binding", (t) => {
  const folder = initRepo(t, "review-folder-");
  git(folder, ["remote", "add", "origin", "https://github.com/o/home.git"]);
  const projects = [
    { id: "p-or", kind: "repo", key: "o/r", default_cwd: "/nowhere" },
    { id: "p-home", kind: "folder", key: "_folder/home", default_cwd: folder },
    { id: "p-gone", kind: "folder", key: "_folder/gone", default_cwd: "/nowhere" },
  ];
  const gh = fakeRun([["archon project list --json", ok({ projects })]]);
  const map = projectRepositories(gh.fn, runGit);
  assert.deepEqual([...map], [["p-or", "o/r"], ["p-home", "o/home"]]);
  const repositoryOf = runRepository(map, [{ id: "b-build", repository: "o/bound" }]);
  assert.equal(repositoryOf(run({ project: "p-home" })), "o/home");
  assert.equal(repositoryOf(run({ project: null })), "o/bound");
  assert.equal(repositoryOf(run({ project: "p-gone", binding: null })), null);
});

