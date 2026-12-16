import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { READS_FILE } from "../../archon-shared/scripts/gh-tally.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { NO_WORKTREE, gaveUp } from "../../archon-shared/scripts/worker.mjs";

// What the discovery tick leaves in its own run folder and says at its end,
// and what its worker run takes from that folder. The tick runs in the
// repository's own checkout with no worktree of its own; the worker, which
// Archon gives one, decides the records (archon-shared/scripts/worker.mjs).
const DISCOVERY = fileURLToPath(new URL("./discovery.mjs", import.meta.url));
const discovery = (args, cwd, env = {}) =>
  spawnSync(process.execPath, [DISCOVERY, ...args], { cwd, encoding: "utf8", env: { ...process.env, WORKFLOW_ID: "tick-12345678", ...env } });

const TIMEOUT = "Timed out creating workspace. Git repository may be slow or unavailable.";
const SUBMODULE = "Submodule initialization failed. Check credentials and network access to submodule remotes";

// The tick's artifacts folder: `discovery/` holds what collect wrote.
const tickFolder = (t, collected, files = {}) => {
  const root = scratch(t, "discovery-tick-");
  const dir = join(root, "discovery");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "collected.json"), `${JSON.stringify(collected)}\n`);
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, name), `${JSON.stringify(value)}\n`);
  }
  return { root, dir };
};

// The report node has a script of its own (discovery-report.mjs).
const REPORT = fileURLToPath(new URL("./discovery-report.mjs", import.meta.url));
const reportOf = (dir) =>
  JSON.parse(spawnSync(process.execPath, [REPORT, "report", `--dir=${dir}`], { cwd: dir, encoding: "utf8" }).stdout);

const READY = { state: "ready", count: 2, reason: "2 of the 2 waiting" };

// E1: a tick that collected nothing never reaches `work`, so no worker starts
// and Archon builds no worktree. Its report says what collect found.
test("a tick whose collect found nothing reports it, with no worker run", (t) => {
  const { dir } = tickFolder(t, { state: "idle", count: 0, reason: "no discovery waits for a decision" });
  const report = reportOf(dir);
  assert.deepEqual([report.state, report.reason], ["idle", "no discovery waits for a decision"]);
  assert.equal(existsSync(join(dir, "work.json")), false);
});

test("work starts no worker when collect found no record to decide", (t) => {
  const { dir } = tickFolder(t, { state: "idle", count: 0, reason: "no discovery waits for a decision" });
  const refused = discovery(["work", "--workflow=pbi-discovery-queue", `--dir=${dir}`, `--source=${dir}`], dir);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /collect found no record to decide \(idle\)/u);
  assert.equal(existsSync(join(dir, "work.json")), false);
});

test("work refuses a workflow that has no worker run", (t) => {
  const { dir } = tickFolder(t, READY);
  const refused = discovery(["work", "--workflow=pbi-upkeep-queue", `--dir=${dir}`, `--source=${dir}`], dir);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /pbi-upkeep-queue has no worker run/u);
});

test("a tick that started its worker names the worker run, and keeps what collect said", (t) => {
  const { dir } = tickFolder(t, READY, { "work.json": { outcome: "started", run: "w-1", reason: "worker run w-1 decides them in a worktree of its own" } });
  const report = reportOf(dir);
  assert.equal(report.state, "ready");
  assert.equal(report.reason, "2 of the 2 waiting; worker run w-1 decides them in a worktree of its own");
  assert.deepEqual([report.filed, report.tracked, report.dropped], [[], [], []]);
});

// E2 and E3: a worktree that could not be built ends the tick completed. The
// report is busy, as a tick short of API budget is, so the daily review counts
// it as a tick given up and not as a failure; every record still waits.
for (const [name, error] of [
  ["E2 a workspace timeout", TIMEOUT],
  ["E3 a failed submodule checkout", SUBMODULE],
]) {
  test(`${name} ends the tick busy with the error, and leaves every record waiting`, (t) => {
    const reason = gaveUp(error, { cleaned: "The half-built worktree C:/w/task-x was removed." });
    const { dir } = tickFolder(t, READY, { "work.json": { outcome: "gave-up", run: "w-1", error, reason } });
    const report = reportOf(dir);
    assert.equal(report.state, "busy");
    assert.ok(report.reason.startsWith(`${NO_WORKTREE} (${error})`), report.reason);
    assert.match(report.reason, /half-built worktree C:\/w\/task-x was removed/u);
    assert.deepEqual([report.filed, report.tracked, report.dropped], [[], [], []]);
  });
}

test("a tick whose worker never started says every record still waits", (t) => {
  const { dir } = tickFolder(t, READY);
  assert.match(reportOf(dir).reason, /nothing was applied, so every record still waits/u);
});

// --- The worker's first node ---

// Keeps: the worker is the discovery run from its collect on, so it finds what
// the tick left: collected.json, queue.json and the dod-guard pin.
test("adopt copies the tick's folder and prints what collect found, so the worker goes on from it", (t) => {
  const tick = tickFolder(t, READY, { "queue.json": { repository: "o/r", base: null, housekeeping: null, records: [] } });
  writeFileSync(join(tick.root, "dod-guard.json"), '{"root":"C:/dod-guard"}');
  const own = scratch(t, "discovery-worker-");
  const adopted = discovery(["adopt", `--source=${tick.root}`, `--dir=${own}`], own);
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.deepEqual(JSON.parse(adopted.stdout), READY);
  assert.equal(JSON.parse(readFileSync(join(own, "discovery", "queue.json"), "utf8")).repository, "o/r");
  assert.equal(JSON.parse(readFileSync(join(own, "dod-guard.json"), "utf8")).root, "C:/dod-guard");
});

// The daily review sums each run's own github-reads.jsonl, so a copy of the
// tick's file would count the tick's requests a second time under its worker.
test("adopt leaves the tick's GitHub request count with the tick, and keeps the worker's own", (t) => {
  const tick = tickFolder(t, READY);
  writeFileSync(join(tick.root, READS_FILE), '{"at":"2026-12-12T00:00:00Z","charged":200}\n');
  const fresh = scratch(t, "discovery-worker-");
  const adopted = discovery(["adopt", `--source=${tick.root}`, `--dir=${fresh}`], fresh);
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.equal(existsSync(join(fresh, READS_FILE)), false);
  assert.equal(existsSync(join(fresh, "discovery", "collected.json")), true);
  const own = scratch(t, "discovery-worker-");
  const ownReads = '{"at":"2026-12-12T00:01:00Z","charged":3}\n';
  writeFileSync(join(own, READS_FILE), ownReads);
  discovery(["adopt", `--source=${tick.root}`, `--dir=${own}`], own);
  assert.equal(readFileSync(join(own, READS_FILE), "utf8"), ownReads);
});

test("adopt refuses a tick that collected nothing, one with no collect, and its own folder", (t) => {
  const idle = tickFolder(t, { state: "idle", count: 0, reason: "no discovery waits for a decision" });
  const own = scratch(t, "discovery-worker-");
  const nothing = discovery(["adopt", `--source=${idle.root}`, `--dir=${own}`], own);
  assert.equal(nothing.status, 2);
  assert.match(nothing.stderr, /found no record to decide \(idle: no discovery waits for a decision\)/u);
  const bare = scratch(t, "discovery-bare-");
  const missing = discovery(["adopt", `--source=${bare}`, `--dir=${own}`], own);
  assert.match(missing.stderr, /holds no discovery\/collected\.json/u);
  const same = discovery(["adopt", `--source=${own}`, `--dir=${own}`], own);
  assert.match(same.stderr, /must be the tick's/u);
});

test("adopt keeps what the worker already wrote", (t) => {
  const tick = tickFolder(t, READY);
  const own = scratch(t, "discovery-worker-");
  mkdirSync(join(own, "discovery"), { recursive: true });
  writeFileSync(join(own, "discovery", "collected.json"), '{"state":"ready","count":1,"reason":"own"}');
  discovery(["adopt", `--source=${tick.root}`, `--dir=${own}`], own);
  assert.equal(JSON.parse(readFileSync(join(own, "discovery", "collected.json"), "utf8")).reason, "own");
});
