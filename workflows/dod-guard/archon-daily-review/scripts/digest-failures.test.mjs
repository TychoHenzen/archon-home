// What the digest says about why each failed run failed: its deepest failed
// node and that node's error, or, for a run with no failed node, Archon's own
// error on the run and whether any of its nodes started, and the groups they
// form.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { failureOf } from "./run-entries.mjs";
import { gather } from "./collect.mjs";
import { fakeRun, ok } from "./testing/fakes.mjs";

const NOW = Date.parse("2026-12-03T17:10:00Z");
const FIRST = "3205b843-0d9e-46ac-97ce-3e6e2a634f59";
const SECOND = "45144d3b-fcea-4391-8423-8b3031dee15a";
const BASE_BRANCH =
  "Cannot read the base branch for this run's definitions: Cannot detect" +
  " default branch for C:\\repo: Command failed: git -C C:\\repo ls-remote" +
  " --symref --quiet -- origin HEAD refs/heads/*";

// A merge queue run Archon failed before any node started. Archon's listing
// shows it with no nodes and keeps the reason in its metadata.
const unstarted = (id, at, error) => ({
  id,
  workflow_name: "pbi-merge-queue",
  status: "failed",
  codebase_id: null,
  started_at: at,
  completed_at: at,
  working_path: null,
  metadata: { error, stop_reason: { reason: "launch_failed" } },
  nodes: [],
});

// The digest collect writes when Archon lists these failed runs, both in the
// day's runs and as runs nothing picked up.
function digestFor(t, runs) {
  const listing = "archon workflow runs --all --json --verbose";
  const installed = { workflows: [{ name: "pbi-merge-queue" }] };
  const archon = fakeRun([
    [`${listing} --open`, ok({ runs })],
    [listing, ok({ runs })],
    ["archon workflow list --json", ok(installed)],
    ["archon project list --json", ok({ projects: [] })],
  ]);
  const absent = join(scratch(t, "review-digest-"), "absent");
  return gather({
    run: archon.fn,
    git: runGit,
    triggersDir: absent,
    packDir: absent,
    now: NOW,
    hours: 24,
    self: "daily-review-run",
  });
}

const reasonOf = ({ node, error, nodeStarted }) => ({ node, error, nodeStarted });

test(
  "E1: a run that failed before its first node is in the digest with" +
    " node null and the error Archon recorded on the run",
  (t) => {
    const run = unstarted(FIRST, "2026-12-03T07:18:00Z", BASE_BRANCH);
    const digest = digestFor(t, [run]);
    const expected = { node: null, error: BASE_BRANCH, nodeStarted: false };
    assert.deepEqual(reasonOf(digest.failures[0]), expected);
    assert.deepEqual(reasonOf(digest.open[0]), expected);
  },
);

test(
  "E2: a run-level error longer than 600 characters is cut to its first" +
    " 600 followed by ...",
  (t) => {
    const long = `${BASE_BRANCH}.`.padEnd(900, " Pass --base.");
    assert.equal(long.length, 900);
    const run = unstarted(FIRST, "2026-12-03T07:18:00Z", long);
    const digest = digestFor(t, [run]);
    const expected = { node: null, error: `${long.slice(0, 600)}...`, nodeStarted: false };
    assert.deepEqual(reasonOf(digest.failures[0]), expected);
  },
);

test(
  "E3: runs that failed the same way before any node, ids aside, form" +
    " one failure group for their queue",
  (t) => {
    // Archon names a run by the start of its id, as in its worktree branches.
    const named = (id) => BASE_BRANCH.replace("this run's", `run ${id.slice(0, 8)}'s`);
    assert.notEqual(named(FIRST), named(SECOND));
    const digest = digestFor(t, [
      unstarted(SECOND, "2026-12-03T07:48:00Z", named(SECOND)),
      unstarted(FIRST, "2026-12-03T07:18:00Z", named(FIRST)),
    ]);
    assert.equal(digest.failureGroups.length, 1);
    const [{ signature, runs }] = digest.failureGroups;
    const line =
      /^pbi-merge-queue before any node: Cannot read the base branch for run #'s/u;
    assert.match(signature, line);
    assert.deepEqual(runs, [SECOND, FIRST]);
  },
);

test(
  "a run with a failed node keeps that node's id and error, whatever" +
    " Archon recorded on the run",
  () => {
    const failed = (nodeId, error) => ({ nodeId, state: "failed", error });
    const run = {
      ...unstarted(FIRST, "2026-12-03T07:18:00Z", "DAG workflow failed"),
      nodes: [
        failed("steps", "child failed"),
        failed("steps.root__act", "settle did not run"),
      ],
    };
    const expected = { node: "steps.root__act", error: "settle did not run", nodeStarted: true };
    assert.deepEqual(failureOf(run), expected);
  },
);

test(
  "a run Archon failed after its nodes ran, with no failed node, is not" +
    " grouped as failing before any node",
  (t) => {
    // Archon's backstop fails a run its executor left running.
    const exited = "Workflow exited without finalizing \u2014 see logs";
    const done = (nodeId) => ({ nodeId, state: "completed" });
    const finished = {
      ...unstarted(SECOND, "2026-12-03T07:48:00Z", exited),
      metadata: { error: exited, stop_reason: { reason: "not_finalized" } },
      nodes: [done("pick"), done("steps"), done("report")],
    };
    const queued = { ...unstarted(FIRST, "2026-12-03T07:18:00Z", exited), nodes: [{ nodeId: "pick", state: "pending" }] };
    const digest = digestFor(t, [finished, queued]);
    assert.deepEqual(reasonOf(digest.failures[0]), { node: null, error: exited, nodeStarted: true });
    assert.deepEqual(reasonOf(digest.failures[1]), { node: null, error: exited, nodeStarted: false });
    assert.deepEqual(
      digest.failureGroups.map(({ signature, runs }) => [signature, runs]),
      [
        [`pbi-merge-queue after its nodes started: ${exited}`, [SECOND]],
        [`pbi-merge-queue before any node: ${exited}`, [FIRST]],
      ],
    );
  },
);
