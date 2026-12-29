// A discovery turn reads the Project only when records are waiting; a follow-up
// turn reads it before planning. A turn whose read found the Project changed,
// or whose API budget is short, does no work and ends busy, and the next turn
// reads again (#213, #205). A real read failure still fails it.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { collectCommand as discoveryCollect } from "../../archon-pbi-discovery-queue/scripts/collect.mjs";
import { collectCommand as followUpCollect } from "../../archon-pbi-follow-up-queue/scripts/collect.mjs";
import { LOW_BUDGET, withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { PROJECT_CHANGED } from "../../archon-shared/scripts/project-changed.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { record, recordComment } from "../../archon-pbi-discovery-queue/scripts/testing/comments.mjs";
import { fakeGitHub } from "../../archon-pbi-discovery-queue/scripts/testing/github.mjs";
import { GITHUB, takeSnapshot } from "./closure-run.mjs";
import { changing, failingSnapshot, READ } from "./testing/failing-snapshot.mjs";
import { github } from "./testing/slow-github.mjs";

// Archon sets it for every node of a run, and collect refuses to run without
// it. Each test file runs in a process of its own, so this leaks nowhere.
process.env.WORKFLOW_ID = "tick-12345678";

const QUEUES = [
  {
    name: "discovery queue",
    collect: discoveryCollect,
    args: { workflow: "pbi-discovery-queue", "waiting-limit": "16" },
    // What a ready turn writes for its worker: the records, or the follow-ups.
    queued: "queue.json",
  },
  {
    name: "follow-up queue",
    collect: followUpCollect,
    args: { workflow: "pbi-follow-up-queue", "ask-after-days": "7", now: "1800000000000" },
    queued: "queue.json",
  },
];

// The collect step's two reads, with the Project snapshot taken through the
// real closure commands (closure-run.mjs) against `reads`, as queue.mjs's
// snapshot takes it. No other run is live.
const readsOf = (reads, limits = reads.limits) => ({
  live: () => [],
  read: (options) => withinBudget(() => takeSnapshot(options, { ...GITHUB, ...reads }), { limits }),
});

// Runs `queue`'s collect step in a fresh run folder with `reads`.
function collecting(t, queue, reads, github) {
  const dir = scratch(t, "collect-changed-");
  const options = { repository: "o/r", dir, ...queue.args };
  return { dir, collect: () => JSON.parse(queue.collect(options, reads, github)) };
}

for (const queue of QUEUES) {
  const discoveryRunner = queue.name === "discovery queue"
    ? fakeGitHub({ labelled: [12], comments: { 12: [recordComment(100, 12, [record("waiting")])] } }).run
    : undefined;

  test(`E: a ${queue.name} turn with work waiting whose read found the Project changed ends busy`, (t) => {
    const { ran, reads } = changing(62, 63);
    const { dir, collect } = collecting(t, queue, readsOf(reads), discoveryRunner);
    const chosen = collect();
    assert.deepEqual([chosen.state, chosen.count], ["busy", 0]);
    assert.ok(chosen.reason.startsWith(PROJECT_CHANGED), chosen.reason);
    assert.match(chosen.reason, /the read found 62 items and the Project reports 63\)/u);
    assert.match(chosen.reason, /the next tick reads the Project again$/u);
    assert.equal(existsSync(join(dir, queue.queued)), false);
    assert.deepEqual(ran, ["snapshot"]);
  });

  test(`Keeps: a ${queue.name} turn with work waiting whose API budget is short still ends busy`, (t) => {
    const { ran, reads } = github();
    const short = { remaining: 10, limit: 5000, reset: 0 };
    const { dir, collect } = collecting(
      t,
      queue,
      readsOf(reads, () => ({ core: short, graphql: short })),
      discoveryRunner,
    );
    const chosen = collect();
    assert.deepEqual([chosen.state, chosen.count], ["busy", 0]);
    assert.ok(chosen.reason.startsWith(LOW_BUDGET), chosen.reason);
    assert.equal(existsSync(join(dir, queue.queued)), false);
    assert.deepEqual(ran, []);
  });

  test(`Keeps: a ${queue.name} turn with work waiting whose read is refused with a 403 still fails`, (t) => {
    const line = `${READ}gh: Resource not accessible by personal access token (HTTP 403)`;
    const { dir, collect } = collecting(
      t,
      queue,
      readsOf(failingSnapshot(line).reads),
      discoveryRunner,
    );
    assert.throws(collect, (error) => error.name !== "ProjectChanged" && error.stderr.includes("HTTP 403"));
    assert.equal(existsSync(join(dir, "collected.json")), false);
  });
}
