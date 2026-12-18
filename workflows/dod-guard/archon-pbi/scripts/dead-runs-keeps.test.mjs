// #214: what the sweep of dead runs still does as before once it keeps a dead
// worker's edits (dead-runs-kept.test.mjs).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { SWEEP_MS } from "./dead-runs.mjs";
import { gaveUp, row, sweeper } from "./testing/dead-runs.mjs";
import { deadWorktree, keptOnGitHub, RUN, spent } from "./testing/dead-worktree.mjs";

test("Keeps: a run with a clean worktree is abandoned and no kept/ branch is made", (t) => {
  const { origin, worktree } = deadWorktree(t, { edit: false });
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  spent(sweeping);
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  assert.deepEqual(keptOnGitHub(origin), []);
  assert.match(sweeping.logged.at(-1), /was abandoned\n$/u);
});

test("Keeps: a run whose worktree is already gone is abandoned", (t) => {
  const sweeping = sweeper(t, [row(RUN, { worktree: join(scratch(t), "removed") })]);
  spent(sweeping);
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  assert.match(sweeping.logged.at(-1), /was abandoned\n$/u);
});

test("Keeps: a dead tick is abandoned at once and keeps nothing", (t) => {
  const { origin, worktree } = deadWorktree(t);
  const sweeping = sweeper(t, [row(RUN, { workflow: "pbi-merge-queue", worktree })]);
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  assert.deepEqual(keptOnGitHub(origin), []);
  assert.equal(git(worktree, ["status", "--porcelain", "-uall"]).split(/\r?\n/u).length, 3);
});

test("Keeps: a worker with resumes left is resumed and its edits stay where they are", (t) => {
  const { origin, worktree } = deadWorktree(t);
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  sweeping.sweep();
  assert.deepEqual([sweeping.resumed, sweeping.abandoned], [[RUN], []]);
  assert.deepEqual(keptOnGitHub(origin), []);
  assert.equal(git(worktree, ["status", "--porcelain", "-uall"]).split(/\r?\n/u).length, 3);
});

test("Keeps: the project's own checkout is never cleaned, since Archon does not remove it", (t) => {
  const { repo, origin } = deadWorktree(t);
  writeFileSync(join(repo, "a.txt"), "the owner's edit\n");
  const sweeping = sweeper(t, [row(RUN, { worktree: repo })]);
  spent(sweeping);
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  assert.deepEqual(keptOnGitHub(origin), []);
  assert.equal(git(repo, ["status", "--porcelain"]), "M a.txt");
});

test("Keeps: a sweep that has used its budget leaves the dead runs it did not reach to the next one", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const sweeping = sweeper(t, [row("a", { workflow: "pbi-merge-queue" }), row("b", { workflow: "pbi-merge-queue" })], {
    during: () => t.mock.timers.tick(SWEEP_MS + 1),
  });
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp("a")]);
  assert.match(sweeping.logged.at(-1), /the sweep ran out of time, so the next one clears the rest\n$/u);
});
