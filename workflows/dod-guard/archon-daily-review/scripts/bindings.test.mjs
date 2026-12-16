// The daily review reads each trigger binding. Archon 0.19.0 refuses to start
// a binding that asks isolation "worktree" for a workflow that runs in place
// (`worktree: enabled: false`): every fire of it fails and none runs
// (archon-shared/scripts/worker.mjs refusedIsolation, GH-4909726997). The
// review puts a `problem` on such a binding so the owner sees it first.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { IN_PLACE } from "../../archon-shared/scripts/worker.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { projectRepositories, readBindings, runRepository } from "./bindings.mjs";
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

// Writes one binding file, named for its workflow and isolation, and returns
// its id. `isolation` is the launch's isolation kind, or null for none.
function bindingFile(dir, workflow, isolation) {
  const id = `${workflow}-${isolation ?? "none"}`;
  const kind = isolation ? { isolation: { kind: isolation } } : {};
  const launch = { cwd: dir, workflowName: workflow, inputs: {}, ...kind };
  const binding = { bindingId: id, capacity: 1, overlap: "skip", launch };
  const file = { version: 1, binding, schedule: { intervalSeconds: 1800 } };
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(file));
  return id;
}

const REFUSED = /^Archon refuses every fire of this binding \("Workflow 'pbi-/u;

test("a queue that runs in place, bound to a worktree, has a problem", (t) => {
  const dir = scratch(t, "review-bindings-");
  for (const workflow of IN_PLACE) {
    bindingFile(dir, workflow, "worktree");
  }
  const found = readBindings(runGit, dir);
  assert.equal(found.length, IN_PLACE.length);
  for (const binding of found) {
    assert.equal(binding.isolation, "worktree");
    assert.match(binding.problem, REFUSED);
    assert.match(binding.problem, /requires in-place execution/u);
  }
});

test("a queue bound to isolation default or none has no problem", (t) => {
  const dir = scratch(t, "review-bindings-ok-");
  const build = ["pbi-build-queue", "default"];
  const none = ["pbi-build-queue", null];
  const cleanup = ["worktree-cleanup", "worktree"];
  const ids = [build, none, cleanup].map((args) => bindingFile(dir, ...args));
  const found = readBindings(runGit, dir);
  const shown = found.map((b) => [b.id, b.isolation, b.problem]);
  assert.deepEqual(shown, [
    [ids[0], "default", undefined],
    [ids[1], "default", undefined],
    [ids[2], "worktree", undefined],
  ]);
});
