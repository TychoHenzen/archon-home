// #267, E2, through pbi.mjs work as the merge queue's work node runs it: the
// guard is wired into the command (a unit test of guardedWorkCommand cannot
// show that), and it reads the pending runs of any age, not the latest 50.
// Archon's listings are faked (testing/fake-archon-preload.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";

const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));
const PRELOAD = new URL("./testing/fake-archon-preload.mjs", import.meta.url).href;
const TICK = "tick-1";

const worker = (id, status) => ({ id, workflow_name: "pbi-merge-work", status, metadata: { inputs: { issue: "3" } } });
const listing = (runs) => JSON.stringify({ runs });

// A tick folder whose pick chose issue 3, and `pbi.mjs work` run in it with
// Archon's listings as `archon` gives them.
function work(t, archon) {
  const dir = join(scratch(t, "work-entry-"), "pbi");
  mkdirSync(dir, { recursive: true });
  const picked = { state: "picked", issue: 3, reason: "Todo", queue: "merge", repository: "o/r" };
  writeFileSync(join(dir, "pick.json"), JSON.stringify(picked));
  const args = [PBI, "work", "--queue=merge", "--workflow=pbi-merge-queue", `--dir=${dir}`, `--source=${dir}`];
  const env = { ...process.env, ...archon, WORKFLOW_ID: TICK, NODE_OPTIONS: `--import=${PRELOAD}` };
  const result = spawnSync(process.execPath, args, { cwd: dir, env, encoding: "utf8" });
  return { dir, result };
}

test("E2: pbi.mjs work starts no worker while a resumed run waits to start, however many runs came after it", (t) => {
  // `workflow status` leaves out a pending run, and the latest 50 runs are all newer than it.
  const other = (id) => ({ ...worker(id, "completed"), metadata: { inputs: { issue: "9" } } });
  const newer = Array.from({ length: 50 }, (_, index) => other(`newer-${index}`));
  const archon = {
    FAKE_ARCHON_STATUS: listing([]),
    FAKE_ARCHON_LATEST: listing(newer),
    FAKE_ARCHON_PENDING: listing([worker("run-resumed", "pending")]),
  };
  const { dir, result } = work(t, archon);
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.outcome, "gave-up");
  assert.equal(out.issue, 3);
  assert.match(out.reason, /#3 already has a live run, pbi-merge-work run-resumed/u);
  assert.equal(JSON.parse(readFileSync(join(dir, "work.json"), "utf8")).outcome, "gave-up");
});

test("E2: pbi.mjs work sees a resumed run that is running or paused in the status listing too", (t) => {
  const archon = { FAKE_ARCHON_STATUS: listing([worker("run-paused", "paused")]), FAKE_ARCHON_PENDING: listing([]) };
  const { result } = work(t, archon);
  assert.match(JSON.parse(result.stdout).reason, /run-paused/u);
});

test("a status listing that printed nothing ends the tick as gave-up, as the pick's read ends it busy", (t) => {
  const { dir, result } = work(t, { FAKE_ARCHON_STATUS: "", FAKE_ARCHON_STATUS_EXIT: "1" });
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.outcome, "gave-up");
  assert.match(out.reason, /#3 has no live-run listing to check, so no worker was started: .*printed nothing/u);
  assert.equal(JSON.parse(readFileSync(join(dir, "work.json"), "utf8")).outcome, "gave-up");
});

test("a status listing that failed with a message fails the node and starts no worker", (t) => {
  const locked = "database is locked";
  const failing = { FAKE_ARCHON_STATUS: "", FAKE_ARCHON_STATUS_EXIT: "1", FAKE_ARCHON_STATUS_ERR: locked };
  const { dir, result } = work(t, failing);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /database is locked/u);
  assert.equal(existsSync(join(dir, "work.json")), false);
});
