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

// What the follow-up tick leaves in its own run folder and says at its end,
// and what its worker run takes from that folder. The tick runs in the
// repository's own checkout with no worktree of its own; the worker, which
// Archon gives one, checks the follow-ups (archon-shared/scripts/worker.mjs).
const CHECK = fileURLToPath(new URL("./check.mjs", import.meta.url));
const check = (args, cwd) =>
  spawnSync(process.execPath, [CHECK, ...args], { cwd, encoding: "utf8", env: { ...process.env, WORKFLOW_ID: "tick-12345678" } });
const REPORT = fileURLToPath(new URL("./check-report.mjs", import.meta.url));
const reportOf = (dir) => JSON.parse(spawnSync(process.execPath, [REPORT, "report", `--dir=${dir}`], { cwd: dir, encoding: "utf8" }).stdout);

const READY = { state: "ready", count: 1, reason: "1 of the 1 due: #121 (follows #200, closed 1 days ago)" };

// The tick's artifacts folder: `follow-up/` holds what collect wrote.
const tickFolder = (t, collected, files = {}) => {
  const root = scratch(t, "follow-up-tick-");
  const dir = join(root, "follow-up");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "collected.json"), `${JSON.stringify(collected)}\n`);
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, name), `${JSON.stringify(value)}\n`);
  }
  return { root, dir };
};

test("a tick that found no follow-up due reports it, with no worker run", (t) => {
  const { dir } = tickFolder(t, { state: "idle", count: 0, reason: "no follow-up is due; not due: #121 waits for #200 to close" });
  const report = reportOf(dir);
  assert.deepEqual([report.state, report.reason], ["idle", "no follow-up is due; not due: #121 waits for #200 to close"]);
  assert.equal(existsSync(join(dir, "work.json")), false);
});

test("work starts no worker when collect found no follow-up to check, or for a workflow with no worker", (t) => {
  const { dir } = tickFolder(t, { state: "idle", count: 0, reason: "no follow-up is due" });
  const refused = check(["work", "--workflow=pbi-follow-up-queue", `--dir=${dir}`, `--source=${dir}`], dir);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /collect found no follow-up to check \(idle\)/u);
  const other = check(["work", "--workflow=pbi-upkeep-queue", `--dir=${dir}`, `--source=${dir}`], dir);
  assert.match(other.stderr, /pbi-upkeep-queue has no worker run/u);
  assert.equal(existsSync(join(dir, "work.json")), false);
});

test("a tick that started its worker names the worker run, and keeps what collect said", (t) => {
  const { dir } = tickFolder(t, READY, { "work.json": { outcome: "started", run: "w-1", reason: "worker run w-1 checks them in a worktree of its own" } });
  const report = reportOf(dir);
  assert.equal(report.state, "ready");
  assert.equal(report.reason, `${READY.reason}; worker run w-1 checks them in a worktree of its own`);
});

for (const [name, error] of [
  ["a workspace timeout", "Timed out creating workspace. Git repository may be slow or unavailable."],
  ["a failed submodule checkout", "Submodule initialization failed. Check credentials and network access to submodule remotes"],
]) {
  test(`${name} ends the tick busy with the error, and leaves every follow-up waiting`, (t) => {
    const reason = gaveUp(error, { cleaned: "The half-built worktree C:/w/task-x was removed." });
    const { dir } = tickFolder(t, READY, { "work.json": { outcome: "gave-up", run: "w-1", error, reason } });
    const report = reportOf(dir);
    assert.equal(report.state, "busy");
    assert.ok(report.reason.startsWith(`${NO_WORKTREE} (${error})`), report.reason);
    assert.deepEqual([report.closed, report.asked, report.waiting], [[], [], []]);
  });
}

// The worker is the follow-up run from its collect on, so it finds what the
// tick left: collected.json, queue.json and the dod-guard pin.
test("adopt copies the tick's folder and prints what collect found, so the worker goes on from it", (t) => {
  const tick = tickFolder(t, READY, { "queue.json": { repository: "o/r", base: null, askAfterDays: 14, followUps: [] } });
  writeFileSync(join(tick.root, "dod-guard.json"), '{"root":"C:/dod-guard"}');
  const own = scratch(t, "follow-up-worker-");
  const adopted = check(["adopt", `--source=${tick.root}`, `--dir=${own}`], own);
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.deepEqual(JSON.parse(adopted.stdout), READY);
  assert.equal(JSON.parse(readFileSync(join(own, "follow-up", "queue.json"), "utf8")).repository, "o/r");
  assert.equal(JSON.parse(readFileSync(join(own, "dod-guard.json"), "utf8")).root, "C:/dod-guard");
});

test("adopt leaves the tick's GitHub request count with the tick", (t) => {
  const tick = tickFolder(t, READY);
  writeFileSync(join(tick.root, READS_FILE), '{"at":"2026-12-12T00:00:00Z","charged":200}\n');
  const fresh = scratch(t, "follow-up-worker-");
  assert.equal(check(["adopt", `--source=${tick.root}`, `--dir=${fresh}`], fresh).status, 0);
  assert.equal(existsSync(join(fresh, READS_FILE)), false);
});

test("adopt refuses a tick that collected nothing, one with no collect, and its own folder", (t) => {
  const idle = tickFolder(t, { state: "idle", count: 0, reason: "no follow-up is due" });
  const own = scratch(t, "follow-up-worker-");
  assert.match(check(["adopt", `--source=${idle.root}`, `--dir=${own}`], own).stderr, /found no follow-up to check \(idle: no follow-up is due\)/u);
  const bare = scratch(t, "follow-up-bare-");
  assert.match(check(["adopt", `--source=${bare}`, `--dir=${own}`], own).stderr, /holds no follow-up\/collected\.json/u);
  assert.match(check(["adopt", `--source=${own}`, `--dir=${own}`], own).stderr, /must be the tick's/u);
});
