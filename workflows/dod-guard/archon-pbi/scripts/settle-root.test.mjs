// close's settleRoot on a root that its steps left in its queue: it holds
// the root quietly on one fake issue, so the queue's next run starts it
// afresh.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  commitAll,
  initRepo,
  scratch,
} from "../../archon-shared/scripts/testing.mjs";
import { settleRoot } from "./pbi-close.mjs";
import { fakeIssue, parksOn } from "./testing/fake-issue.mjs";

const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));

// Root 3 still waits in Backlog, so the refine queue's fresh route still
// sends it to refinement.
const BACKLOG = {
  groups: [
    {
      rootIssueNumber: 3,
      order: 3,
      kind: "eligible",
      status: "Backlog",
      projectStatus: "Backlog",
      reasons: [],
      unfinishedBranch: false,
      openPullRequest: false,
    },
  ],
  missingEvidence: [],
};
const queueOf = () => ({ classified: BACKLOG, verdicts: new Map() });
const DONE = { issue: 3, owner: "refine", outcome: "advanced" };

// Keeps: close parks a root that its steps left in the queue, after a step
// failed or once the run used every one of its steps.
test("close parks a root its steps left in the queue", (t) => {
  const cases = [
    [1, /^A step of the refine queue's run failed on #3 after 1 finished/u],
    [3, /^The refine queue's run used all 3 of its steps on #3, and/u],
  ];
  for (const [finished, reason] of cases) {
    const dir = scratch(t, "pbi-settle-root-");
    const route = { action: "refine", issue: 3, reason: "Backlog" };
    writeFileSync(join(dir, "route.json"), JSON.stringify(route));
    const past = Array.from({ length: finished }, () => DONE);
    const root = { queue: "refine", repository: "o/r", dir, past, number: 3 };
    const issue = fakeIssue();
    const seams = { queueOf, parks: issue.deps };
    const settled = settleRoot({ ...root, limit: null, max: 3 }, seams);
    const { code, fields } = settled;
    assert.deepEqual([code, fields.parked, fields.problem], [0, true, ""]);
    assert.match(fields.reason, reason);
    const parks = parksOn(issue).map(({ blocked }) => blocked);
    assert.equal(parks.length, 1);
    assert.ok(parks[0].includes(fields.reason), parks[0]);
  }
});

// A worker whose preflight failed ran no step: its worktree was not usable, or
// a read it makes failed. That says nothing about the root, so close leaves it
// unparked for the next tick (GH-4909726993).
const PREFLIGHT_FAILED = {
  node: "preflight",
  error: "gh api failed: HTTP 502\nstack line",
};
const ROOT = {
  queue: "refine",
  repository: "o/r",
  past: [],
  number: 3,
  limit: null,
  max: 3,
};

test("close leaves a root unparked when the worker's preflight failed", (t) => {
  const dir = scratch(t, "pbi-settle-preflight-");
  const issue = fakeIssue();
  const seams = {
    queueOf: () => assert.fail("the queue is not read when no step ran"),
    parks: issue.deps,
    failedOf: () => PREFLIGHT_FAILED,
  };
  const { code, fields } = settleRoot({ ...ROOT, dir }, seams);
  assert.deepEqual([code, fields.parked, fields.issue], [0, false, 3]);
  assert.equal(
    fields.reason,
    "the worker's preflight failed before any step ran: " +
      "gh api failed: HTTP 502; #3 stays as it was",
  );
  assert.deepEqual(parksOn(issue), []);
});

test("close still parks a root whose failed node is a step", (t) => {
  const dir = scratch(t, "pbi-settle-step-");
  const issue = fakeIssue();
  const failedOf = () => ({ node: "root__route", error: "boom" });
  const seams = { queueOf, parks: issue.deps, failedOf };
  const { code, fields } = settleRoot({ ...ROOT, dir }, seams);
  assert.deepEqual([code, fields.parked], [0, true]);
  assert.match(fields.reason, /^Step root__route of the refine queue's run /u);
  assert.match(fields.reason, /failed on #3: boom\./u);
  assert.equal(parksOn(issue).length, 1);
});

// The real close, run on the run log of a worker whose preflight failed,
// prints what the fixture's close stub says (the stub is that output, pasted).
function closeSays(t, queue) {
  const repo = initRepo(t, "pbi-close-preflight-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const dir = scratch(t, "pbi-close-preflight-dir-");
  const logs = scratch(t, "pbi-close-preflight-logs-");
  const events = [
    { type: "workflow_start", workflow_name: `pbi-${queue}-work` },
    { type: "node_error", step: "preflight", error: "gh api failed: HTTP 502" },
  ];
  const log = events.map((event) => `${JSON.stringify(event)}\n`).join("");
  writeFileSync(join(logs, "run-1.jsonl"), log);
  const pick = { queue, repository: "o/r", state: "picked", issue: 5 };
  const picked = JSON.stringify({ ...pick, reason: "Todo" });
  writeFileSync(join(dir, "pick.json"), picked);
  const env = { ...process.env, LOG_DIR: logs, WORKFLOW_ID: "run-1" };
  const args = [PBI, "close", `--dir=${dir}`, "--max-steps=10"];
  const options = { cwd: repo, encoding: "utf8", env };
  const result = spawnSync(process.execPath, args, options);
  assert.equal(result.status, 0, result.stderr);
  const stubs = "fixtures/preflight-failed.stubs.yaml";
  const fixture = `../../archon-pbi-${queue}-work/${stubs}`;
  const url = new URL(fixture, import.meta.url);
  const stub = readFileSync(fileURLToPath(url), "utf8");
  const line = stub.split(/\r?\n/u).find((text) => text.startsWith("close: "));
  const said = JSON.parse(line.slice("close: ".length));
  assert.deepEqual(JSON.parse(result.stdout), said);
}

test("close says what the refine worker's fixture stub says", (t) => {
  closeSays(t, "refine");
});

test("close says what the merge worker's fixture stub says", (t) => {
  closeSays(t, "merge");
});

// An outage says nothing about the root, and a hold would spend its one retry.
test("close leaves a root unparked when its step lost the connection", (t) => {
  const dir = scratch(t, "pbi-settle-outage-");
  const errors = [
    "read tcp: wsarecv: An existing connection was forcibly closed by the remote host.",
    "Node 'task' failed: provider reported transient: API Error: Can't reach the API server",
    // write-off #94 on 2026-12-28, when Windows ran out of virtual memory.
    "Node 'root__step' binding 'implement' reads '$root__implement.output', but node 'root__implement' failed " +
      "(Provider plugin codex exited (9) before completing: ), so its output cannot be trusted.",
  ];
  for (const error of errors) {
    const issue = fakeIssue();
    const unread = () => assert.fail("the queue is not read after an outage");
    const seams = { queueOf: unread, parks: issue.deps, failedOf: () => ({ node: "task", error }) };
    const { code, fields } = settleRoot({ ...ROOT, dir }, seams);
    assert.deepEqual([code, fields.parked], [0, false]);
    assert.equal(fields.reason, "task lost its connection; #3 stays as it was, and the next tick carries it on");
    assert.deepEqual(parksOn(issue), []);
  }
});
