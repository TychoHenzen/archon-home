// Registered projects whose folder is gone or is no longer a git repository.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "./cleanup.mjs";
import { failureSentence } from "./failures.mjs";
import { removeLeftBehind } from "./launchfailed.mjs";
import { failed, fakeArchon, left, remoteProject } from "./testing/launchfailed.mjs";

const NAMES = ["locked worktree", "locked worktrees"];

function folder(t, name, { dotGit = false } = {}) {
  const path = join(scratch(t, "wt-scratchpad-"), name);
  mkdirSync(dotGit ? join(path, ".git") : path, { recursive: true });
  return path;
}

test("E1: a registered project whose folder was deleted is kept, not failed", (t) => {
  const gone = join(scratch(t, "wt-scratchpad-"), "probe2");
  const { archon } = fakeArchon({ [gone]: {} });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.removed, []);
  assert.equal(report.kept.length, 1);
  assert.deepEqual(report.kept[0], {
    branch: null,
    path: gone,
    reason: "the project's folder does not exist",
  });
  assert.equal(failureSentence(report.failed, NAMES), undefined);
});

test("E2: a registered project whose folder is not a git repository is kept, not failed", (t) => {
  const probe = folder(t, "probe", { dotGit: true });
  const probe2 = folder(t, "probe2");
  const { archon } = fakeArchon({ [probe]: {}, [probe2]: {} });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(
    report.kept.map(({ path, reason }) => [path, reason]),
    [probe, probe2].map((path) => [path, "the project's folder is not a git repository"]),
  );
  assert.equal(failureSentence(report.failed, NAMES), undefined);
});

test("Keeps: real repositories are still cleaned in the run that lists gone folders", (t) => {
  const gone = join(scratch(t, "wt-scratchpad-"), "probe2");
  const p = remoteProject(t);
  const wt = left(p, "abababab");
  const projects = { [gone]: {}, [folder(t, "probe")]: {}, [p.repo]: failed("abababab") };
  const { archon } = fakeArchon(projects);

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.failed, []);
  assert.equal(report.kept.length, 2);
  assert.equal(report.removed.length, 1);
  assert.equal(existsSync(wt.path), false);
});
