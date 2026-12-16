// The GitHub reads the daily review's digest gives (review.mjs githubReads).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { gather } from "./collect.mjs";
import { githubReads, readsOf, workflowStats } from "./run-stats.mjs";

let serial = 0;
// A completed run, started by the binding `bindingId`, or by hand if null.
function fire(at, bindingId = "b-refine") {
  serial += 1;
  return {
    id: `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`,
    workflow_name: "pbi-refine-queue",
    status: "completed",
    started_at: at,
    completed_at: at,
    metadata: { resource_start: bindingId ? { bindingId } : undefined },
  };
}

const line = (at, charged, more) =>
  ({ at, charged, free: 0, uncounted: 0, ...more });
const NONE = { day: 0, busiestHour: 0, hour: null, free: 0 };
const reads = (counts) => ({ ...NONE, uncounted: 0, unrecorded: 0, ...counts });

test("each binding's row gives its reads in the digest's busiest hour", () => {
  const quiet = fire("2026-11-24T09:00:00Z");
  const busy = fire("2026-11-24T10:00:00Z");
  const merge = fire("2026-11-24T10:10:00Z", "b-merge");
  const lines = new Map([
    [quiet.id, [line("2026-11-24T09:00:05Z", 60, { free: 1 })]],
    [busy.id, [line("2026-11-24T10:00:05Z", 50, { free: 209 })]],
    [merge.id, [line("2026-11-24T10:10:05Z", 40, { free: 1, uncounted: 1 })]],
  ]);
  const read = (r) => lines.get(r.id) ?? null;
  const runs = [quiet, busy, fire("2026-11-24T08:00:00Z"), merge];

  // The busiest hour of all is 10:00. The refine binding's own busiest
  // hour is 09:00, yet it took the most of 10:00 as well.
  const all = githubReads(runs, read);
  const rows = workflowStats(runs, read, all.hour);
  const row = (id) => rows.find(({ binding }) => binding === id).githubReads;

  const fired = { day: 150, busiestHour: 90, hour: "2026-11-24T10:00Z" };
  const counts = { free: 211, uncounted: 1, unrecorded: 1 };
  assert.deepEqual(all, reads({ ...fired, ...counts }));
  const own = { day: 110, busiestHour: 60, hour: "2026-11-24T09:00Z" };
  const refine = reads({ ...own, free: 210, inBusiestHour: 50, unrecorded: 1 });
  assert.deepEqual(row("b-refine"), refine);
  assert.equal(row("b-merge").inBusiestHour, 40);
  assert.equal(row("b-merge").uncounted, 1);
  assert.deepEqual(githubReads([], read), reads({}));
});

test("readsOf reads the lines a run's scripts left in its folder", (t) => {
  const root = scratch(t, "review-reads-");
  const fired = { ...fire("2026-11-24T10:00:00Z"), output_root: root };
  assert.equal(readsOf(fired), null);
  assert.equal(readsOf(fire("2026-11-24T10:00:00Z")), null);
  const folder = join(root, "artifacts", "runs", fired.id);
  mkdirSync(folder, { recursive: true });
  const saved = { at: "2026-11-24T10:00:05Z", script: "pbi.mjs", charged: 2 };
  writeFileSync(join(folder, "github-reads.jsonl"), JSON.stringify(saved));
  assert.deepEqual(readsOf(fired), [line("2026-11-24T10:00:05Z", 2)]);
});

test("the digest gives the reads of every bound fire, and each row's", (t) => {
  const build = fire("2026-11-24T12:00:00Z", "b-build");
  const merge = fire("2026-11-24T12:20:00Z", "b-merge");
  const byHand = fire("2026-11-24T12:30:00Z", null);
  const self = { ...fire("2026-11-24T23:59:00Z"), status: "running" };
  const replies = [
    ["workflow runs --all --json --verbose --open", { runs: [] }],
    ["workflow runs", { runs: [self, byHand, merge, build] }],
    ["workflow list", { workflows: [] }],
    ["project list", { projects: [] }],
  ];
  const run = (...call) => {
    const said = call.flat().slice(1).join(" ");
    const [, reply] = replies.find(([start]) => said.startsWith(start));
    return { status: 0, stdout: JSON.stringify(reply), stderr: "" };
  };
  const charged = new Map([[build.id, 3], [merge.id, 2], [byHand.id, 900]]);
  const read = (r) => [line(r.started_at, charged.get(r.id))];
  const window = { now: Date.parse("2026-11-25T00:00:00Z"), hours: 24 };
  const dirs = { triggersDir: scratch(t, "rt-"), packDir: initRepo(t, "rp-") };
  const options = { run, git: runGit, read, self: self.id };
  const digest = gather({ ...options, ...dirs, ...window });

  const fired = reads({ day: 5, busiestHour: 5, hour: "2026-11-24T12:00Z" });
  assert.deepEqual(digest.githubReads, fired);
  const rows = new Map(digest.workflows.map((row) => [row.binding, row]));
  assert.equal(rows.get(null).githubReads.day, 900);
  assert.equal(rows.get("b-merge").githubReads.inBusiestHour, 2);
  assert.equal(rows.get("b-build").githubReads.inBusiestHour, 3);
});
