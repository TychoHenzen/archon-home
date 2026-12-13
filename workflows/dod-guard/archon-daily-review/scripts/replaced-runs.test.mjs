// A queue run that failed before or after its pick, a manual run that failed,
// and the later run that replaces each, as the daily review lists them.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { applyDecisions, gather } from "./review.mjs";
import {
  cancel, cancellable, decisionsOf, fakeRun, ok,
} from "./testing/fakes.mjs";
import {
  closed, failedAtPick, failedNode, failedOnRoot, idleRun, nothingTaken,
  preflight, queueRun, report,
} from "./testing/queue-runs.mjs";
import { run as listedRun } from "./testing/runs.mjs";

const QUEUES = ["refine", "build", "merge"];
const workflows = [
  ...QUEUES.map((queue) => ({ name: `pbi-${queue}-queue` })),
  { name: "clean-house" },
];
const project = (id, key) => ({ id, kind: "repo", key, default_cwd: "/nowhere" });
const PROJECT = project("p-or", "o/r");
const LIST = "archon workflow runs --all --json --verbose";

// Every queue's binding, as the trigger files that still exist.
function bindingsIn(t) {
  const triggersDir = scratch(t, "review-triggers-");
  for (const queue of QUEUES) {
    const bindingId = `b-${queue}`;
    const launch = { workflowName: `pbi-${queue}-queue` };
    const binding = { bindingId, launch };
    const path = join(triggersDir, `${bindingId}.json`);
    writeFileSync(path, JSON.stringify({ binding }));
  }
  return triggersDir;
}

// What the daily review lists for each failed run among `runs`: its issue
// and why nobody would resume it, as collect writes them into the digest.
function reviewed(t, runs, projects = [PROJECT]) {
  const failed = runs.filter(({ status }) => status === "failed");
  const archon = fakeRun([
    [`${LIST} --open`, ok({ runs: failed })],
    [LIST, ok({ runs })],
    ["archon workflow list --json", ok({ workflows })],
    ["archon project list --json", ok({ projects })],
    ["gh api repos/o/r/issues/", ok({ state: "open", title: "t" })],
  ]);
  const digest = gather({
    run: archon.fn,
    git: runGit,
    triggersDir: bindingsIn(t),
    packDir: scratch(t, "review-pack-"),
    now: Date.parse("2026-12-03T17:10:00Z"),
    hours: 24,
    self: "self",
  });
  return { ...digest, limit: 10 };
}
const listed = (digest, { id }) => {
  const { issue, stale } = digest.open.find((entry) => entry.id === id);
  return { issue, stale };
};
const replacedBy = ({ id }) => ({
  kind: "superseded",
  reason: `a later run on the same work completed (${id})`,
});

// What apply does with a cancel of `failed`: the stale reasons it checked
// again, and whether it cancelled the run.
function cancelled(t, digest, failed) {
  const archon = cancellable([failed.id]);
  const { applied } = applyDecisions({
    run: archon.fn,
    git: runGit,
    triggersDir: scratch(t),
    digest,
    decisions: decisionsOf([cancel(failed.id)]),
  });
  const abandon = `archon workflow abandon ${failed.id} --json`;
  return {
    checked: applied.map(({ stale }) => stale),
    cancelled: archon.calls.includes(abandon),
  };
}

test(
  "E1: a later idle run replaces a run that failed before its pick," +
    " so the review may cancel it",
  (t) => {
    const merge = (at, nodes) =>
      queueRun({ queue: "merge", at, status: "failed", nodes });
    const failed = merge("2026-12-03T07:18:00Z", [
      failedNode("preflight", "gh: HTTP 502 Bad Gateway"),
      nothingTaken(),
    ]);
    // A run that failed before any step started shows no nodes at all.
    const bare = merge("2026-12-03T07:20:00Z", []);
    const alsoFailed = merge("2026-12-03T07:33:00Z", [
      failedNode("preflight", "gh: HTTP 504"),
    ]);
    // Another binding's idle run is not a run of this schedule.
    const other = { queue: "merge", binding: "b-other" };
    const otherSchedule = idleRun({ ...other, at: "2026-12-03T07:40:00Z" });
    const idle = idleRun({ queue: "merge", at: "2026-12-03T07:48:00Z" });
    const nextIdle = idleRun({ queue: "merge", at: "2026-12-03T08:18:00Z" });

    const runs = [failed, bare, alsoFailed, otherSchedule, idle, nextIdle];
    const digest = reviewed(t, runs);

    const replaced = { issue: null, stale: replacedBy(idle) };
    assert.deepEqual(listed(digest, failed), replaced);
    assert.deepEqual(listed(digest, bare), replaced);
    assert.deepEqual(listed(digest, alsoFailed), replaced);
    // apply checks the reason again before it cancels the run.
    const checked = [replacedBy(idle).reason];
    const outcome = { checked, cancelled: true };
    assert.deepEqual(cancelled(t, digest, failed), outcome);
  },
);

test(
  "E2: a later run that worked on an issue also replaces a run that" +
    " failed while it picked",
  (t) => {
    const reason = "the run chose no root; its log says why";
    const failed = queueRun({
      queue: "refine",
      at: "2026-12-03T01:19:00Z",
      status: "failed",
      nodes: [
        preflight(),
        failedNode(
          "roots",
          "Loop-group node 'roots' failed at iteration 1: 'pick'",
        ),
        report({ state: "none", reason }),
        failedNode(
          "roots.pick",
          "Bash node 'pick' failed [exit 2]: pbi.mjs: " +
            "archon workflow status failed:",
        ),
        closed("roots.close", reason),
      ],
    });
    const worked = idleRun({
      queue: "refine",
      at: "2026-12-03T01:49:00Z",
      roots: [7],
    });

    const digest = reviewed(t, [failed, worked]);

    const replaced = { issue: null, stale: replacedBy(worked) };
    assert.deepEqual(listed(digest, failed), replaced);
  },
);

test(
  "E3: a refine run that failed after its pick shows its issue, and only" +
    " a later run that worked that issue replaces it",
  (t) => {
    const refine = (at, roots) => idleRun({ queue: "refine", at, roots });
    const failed = failedOnRoot({
      queue: "refine",
      at: "2026-12-03T10:12:00Z",
      issue: 6,
      stage: "root__refine",
    });
    const idle = refine("2026-12-03T10:42:00Z");
    const otherIssue = refine("2026-12-03T11:12:00Z", [7]);
    const sameIssue = refine("2026-12-03T11:42:00Z", [6]);

    const before = reviewed(t, [failed, idle, otherIssue]);
    const after = reviewed(t, [failed, idle, otherIssue, sameIssue]);

    assert.deepEqual(listed(before, failed), { issue: 6, stale: null });
    const replaced = { issue: 6, stale: replacedBy(sameIssue) };
    assert.deepEqual(listed(after, failed), replaced);
  },
);

test(
  "E4: a build run that failed after its pick shows its issue, and a later" +
    " idle build run does not replace it",
  (t) => {
    const build = { queue: "build", issue: 12, stage: "root__start" };
    const failed = failedOnRoot({ ...build, at: "2026-12-03T12:00:00Z" });
    // A run that moved #11 on first still failed on #12, its last pick.
    const secondRoot = failedOnRoot({
      ...build,
      at: "2026-12-03T12:10:00Z",
      earlier: [11],
    });
    const idle = idleRun({ queue: "build", at: "2026-12-03T12:30:00Z" });

    const digest = reviewed(t, [failed, secondRoot, idle]);

    const kept = { issue: 12, stale: null };
    assert.deepEqual(listed(digest, failed), kept);
    assert.deepEqual(listed(digest, secondRoot), kept);
  },
);

test(
  "E5: a run that moved a root on and then failed at its next pick is" +
    " replaced by its schedule's next completed run, an idle one included",
  (t) => {
    const failed = failedAtPick({
      queue: "refine",
      at: "2026-12-03T09:00:00Z",
      roots: [43],
    });
    const alsoFailed = queueRun({
      queue: "refine",
      at: "2026-12-03T09:10:00Z",
      status: "failed",
      nodes: [failedNode("preflight", "gh: HTTP 502 Bad Gateway")],
    });
    // Another schedule's idle run is not a run of this schedule.
    const other = { queue: "refine", binding: "b-other" };
    const otherSchedule = idleRun({ ...other, at: "2026-12-03T09:20:00Z" });
    const idle = idleRun({ queue: "refine", at: "2026-12-03T09:30:00Z" });
    const nextIdle = idleRun({ queue: "refine", at: "2026-12-03T10:00:00Z" });

    const before = reviewed(t, [failed, alsoFailed, otherSchedule]);
    const digest = reviewed(t, [
      failed, alsoFailed, otherSchedule, idle, nextIdle,
    ]);

    assert.deepEqual(listed(before, failed), { issue: 43, stale: null });
    const replaced = { issue: 43, stale: replacedBy(idle) };
    assert.deepEqual(listed(digest, failed), replaced);
    // apply checks the reason again before it cancels the run.
    const checked = [replacedBy(idle).reason];
    const outcome = { checked, cancelled: true };
    assert.deepEqual(cancelled(t, digest, failed), outcome);
  },
);

test(
  "E6: a run that failed after its pick, on a root that held unfinished" +
    " work, is replaced only by a later run on that issue of its project",
  (t) => {
    // Its report names #11 as picked, as the report of a run that failed at
    // its second pick names #11, but its loop's pick shows #12 taken.
    const failed = failedOnRoot({
      queue: "build",
      at: "2026-12-03T12:00:00Z",
      issue: 12,
      stage: "root__start",
      earlier: [11],
    });
    const idle = idleRun({ queue: "build", at: "2026-12-03T12:30:00Z" });
    const otherIssue = idleRun({
      queue: "build",
      at: "2026-12-03T13:00:00Z",
      roots: [11],
    });
    const otherProject = {
      ...idleRun({ queue: "build", at: "2026-12-03T13:30:00Z", roots: [12] }),
      codebase_id: "p-other",
    };
    // Another workflow's run on the same issue is not on its line either.
    const otherWorkflow = idleRun({
      queue: "refine",
      at: "2026-12-03T13:45:00Z",
      roots: [12],
    });
    const sameIssue = idleRun({
      queue: "build",
      at: "2026-12-03T14:00:00Z",
      roots: [12],
    });
    const projects = [PROJECT, project("p-other", "o/other")];

    const others = [idle, otherIssue, otherProject, otherWorkflow];

    const before = reviewed(t, [failed, ...others], projects);
    const after = reviewed(t, [failed, ...others, sameIssue], projects);

    assert.deepEqual(listed(before, failed), { issue: 12, stale: null });
    const replaced = { issue: 12, stale: replacedBy(sameIssue) };
    assert.deepEqual(listed(after, failed), replaced);
  },
);

test(
  "E7: a failed manual run on one repository is not replaced by a manual" +
    " run of the same workflow on another repository",
  (t) => {
    const manual = (project, at, status) =>
      listedRun({
        workflow: "clean-house",
        binding: null,
        project,
        status,
        at,
      });
    const failed = manual("p-a", "2026-12-03T08:00:00Z", "failed");
    const onOther = manual("p-b", "2026-12-03T09:00:00Z", "completed");
    const onSame = manual("p-a", "2026-12-03T10:00:00Z", "completed");
    const projects = [project("p-a", "o/a"), project("p-b", "o/b")];

    const before = reviewed(t, [failed, onOther], projects);
    const after = reviewed(t, [failed, onOther, onSame], projects);

    assert.deepEqual(listed(before, failed), { issue: null, stale: null });
    const replaced = { issue: null, stale: replacedBy(onSame) };
    assert.deepEqual(listed(after, failed), replaced);
  },
);
