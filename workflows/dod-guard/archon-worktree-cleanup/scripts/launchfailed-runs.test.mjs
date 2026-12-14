// What the launch-failed pass makes of the run that built a locked worktree.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runGit } from "./cleanup.mjs";
import { removeLeftBehind } from "./launchfailed.mjs";
import {
  failed,
  fakeArchon,
  left,
  record,
  remoteProject,
} from "./testing/launchfailed.mjs";

test("a worktree that a live run holds is never removed", (t) => {
  const p = remoteProject(t);
  const live = ["running", "pending", "paused"].map((status, i) => {
    const run = `1111111${i}`;
    const wt = left(p, run);
    return { status, run, wt, record: record(run, status) };
  });
  const runs = Object.fromEntries(live.map((one) => [one.run, one.record]));
  const { archon } = fakeArchon({ [p.repo]: runs });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(report.removed, []);
  assert.deepEqual(
    report.kept.map(({ reason }) => reason),
    live.map((one) => `run ${one.record.id} is ${one.status}`),
  );
  for (const { wt } of live) {
    assert.equal(existsSync(join(wt.path, "Assets", "a.txt")), true);
  }
});

// Archon finds a short id only among the runs of the repository it is asked
// from, so the pass has to ask from the repository that holds each worktree.
test("a live run of another registered repository keeps its worktree", (t) => {
  const first = remoteProject(t);
  const second = remoteProject(t);
  const ended = left(first, "22222220");
  const held = left(second, "22222221");
  const live = record("22222221", "running");
  const { archon } = fakeArchon({
    [first.repo]: failed("22222220"),
    [second.repo]: { 22222221: live },
  });

  const report = removeLeftBehind({ archon, git: runGit });

  const removed = report.removed.map(({ branch }) => branch);
  const reasons = report.kept.map(({ reason }) => reason);
  assert.deepEqual(removed, [ended.branch]);
  assert.deepEqual(reasons, [`run ${live.id} is running`]);
  assert.equal(existsSync(held.path), true);
});

test("a cancelled run, and one with no record, count as left behind", (t) => {
  const p = remoteProject(t);
  const cancelled = left(p, "55555555");
  const unknown = left(p, "66666666");
  const runs = { 55555555: record("55555555", "cancelled") };
  const { archon } = fakeArchon({ [p.repo]: runs });

  const report = removeLeftBehind({ archon, git: runGit });

  assert.deepEqual(
    report.removed.map(({ branch, ended }) => [branch, ended]),
    [
      [cancelled.branch, "cancelled"],
      [unknown.branch, "no record"],
    ],
  );
  assert.equal(existsSync(cancelled.path) || existsSync(unknown.path), false);
});
