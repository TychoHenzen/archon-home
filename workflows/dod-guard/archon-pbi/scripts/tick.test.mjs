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
import { pbiReport } from "./testing/pbi-cli.mjs";

// What a queue's tick leaves in its own run folder and says at its end, and
// what its worker run takes from that folder. The tick runs in the repository's
// own checkout with no worktree of its own; the worker, which Archon gives one,
// does the work (archon-shared/scripts/worker.mjs).
const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));
const pbi = (args, cwd, env = {}) =>
  spawnSync(process.execPath, [PBI, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });

const TIMEOUT = "Timed out creating workspace. Git repository may be slow or unavailable.";

const tickFolder = (t, pick, work) => {
  const root = scratch(t, "pbi-tick-");
  const dir = join(root, "pbi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pick.json"), `${JSON.stringify({ queue: "refine", repository: "o/r", at: "2026-12-12T00:00:00Z", ...pick })}\n`);
  if (work) {
    writeFileSync(join(dir, "work.json"), `${JSON.stringify(work)}\n`);
  }
  return { root, dir };
};

const reportOf = (dir) => JSON.parse(pbiReport(dir).stdout);

// E1: a fire with nothing to do starts no worker, so Archon builds no worktree.
// Its close and report say it found nothing, as a queue run's did.
test("a tick that found nothing starts no worker and says so", (t) => {
  const { dir } = tickFolder(t, { state: "idle", issue: null, reason: "no root waits for the refine queue" });
  const closed = pbi(["tick", `--dir=${dir}`], dir);
  assert.equal(closed.status, 0, closed.stderr);
  assert.equal(existsSync(join(dir, "work.json")), false);
  assert.deepEqual(reportOf(dir), { state: "idle", issue: null, reason: "idle: no root waits for the refine queue", roots: [] });
});

test("a tick that found another run at work is busy, as before", (t) => {
  const { dir } = tickFolder(t, { state: "busy", issue: null, reason: "pbi-refine-queue is already running (a)" });
  pbi(["tick", `--dir=${dir}`], dir);
  assert.equal(reportOf(dir).state, "busy");
});

test("a tick that started its worker names the worker run and lists the root", (t) => {
  const { dir } = tickFolder(
    t,
    { state: "picked", issue: 12, reason: "Todo" },
    { outcome: "started", run: "w-1" },
  );
  const closed = JSON.parse(pbi(["tick", `--dir=${dir}`], dir).stdout);
  assert.deepEqual([closed.parked, closed.issue, closed.steps], [false, 12, []]);
  assert.deepEqual(reportOf(dir), {
    state: "picked",
    issue: 12,
    reason: "#12 is built by worker run w-1 in a worktree of its own",
    roots: [12],
  });
});

// E2 and E3: a worktree that could not be built ends the tick completed. The
// report says it gave up for its worktree, with Archon's error, and names no
// root, because the root was left as it was.
for (const [name, error] of [
  ["E2 a workspace timeout", TIMEOUT],
  ["E3 a failed submodule checkout", "Submodule initialization failed. Check credentials and network access to submodule remotes"],
]) {
  test(`${name} ends the tick busy with the error, and takes no root`, (t) => {
    const reason = gaveUp(error, { issue: 12, cleaned: "The half-built worktree C:/w/task-x was removed." });
    const { dir } = tickFolder(t, { state: "picked", issue: 12, reason: "Todo" }, { outcome: "gave-up", run: "w-1", error, reason });
    const closed = pbi(["tick", `--dir=${dir}`], dir);
    assert.equal(closed.status, 0, closed.stderr);
    const report = reportOf(dir);
    assert.deepEqual([report.state, report.issue, report.roots], ["busy", null, []]);
    assert.ok(report.reason.startsWith(`busy: ${NO_WORKTREE} (${error})`), report.reason);
    assert.match(report.reason, /#12, the root it chose, stays as it was/u);
    assert.match(report.reason, /half-built worktree C:\/w\/task-x was removed/u);
  });
}

test("a tick whose worker never started says so, and still names the root it chose", (t) => {
  const { dir } = tickFolder(t, { state: "picked", issue: 12, reason: "Todo" });
  pbi(["tick", `--dir=${dir}`], dir);
  assert.match(reportOf(dir).reason, /^#12 was chosen, but its worker run did not start/u);
});

test("a tick that chose nothing says so", (t) => {
  const root = scratch(t, "pbi-tick-none-");
  const dir = join(root, "pbi");
  pbi(["tick", `--dir=${dir}`], root);
  assert.equal(JSON.parse(pbiReport(dir, root).stdout).state, "none");
});

test("a tick drops its Project snapshots when it gave up, as it does when it found nothing", (t) => {
  const reason = gaveUp(TIMEOUT, { issue: 12 });
  const { dir } = tickFolder(t, { state: "picked", issue: 12, reason: "Todo" }, { outcome: "gave-up", run: "w-1", error: TIMEOUT, reason });
  writeFileSync(join(dir, "snapshot.json"), "{}");
  writeFileSync(join(dir, "annotated.json"), "{}");
  pbi(["tick", `--dir=${dir}`], dir);
  reportOf(dir);
  assert.equal(existsSync(join(dir, "snapshot.json")), false);
  assert.equal(existsSync(join(dir, "annotated.json")), false);
});

// --- The worker's first node ---

// Keeps: the worker is the queue run from its pick on, so it finds what the tick
// left: the pick, the Project snapshots and the plugin list review reads, and
// the dod-guard pin.
test("adopt copies the tick's folder and prints the pick, so the worker goes on from it", (t) => {
  const tick = tickFolder(t, { state: "picked", issue: 12, reason: "Todo" });
  writeFileSync(join(tick.dir, "snapshot.json"), '{"s":1}');
  writeFileSync(join(tick.root, "plugins.json"), "[]");
  writeFileSync(join(tick.root, "dod-guard.json"), '{"root":"C:/dod-guard"}');
  const own = scratch(t, "pbi-worker-");
  const adopted = pbi(["adopt", `--source=${tick.root}`, `--dir=${own}`], own);
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.deepEqual(JSON.parse(adopted.stdout), { state: "picked", issue: 12, reason: "Todo" });
  assert.equal(readFileSync(join(own, "pbi", "snapshot.json"), "utf8"), '{"s":1}');
  assert.equal(readFileSync(join(own, "plugins.json"), "utf8"), "[]");
  assert.equal(JSON.parse(readFileSync(join(own, "dod-guard.json"), "utf8")).root, "C:/dod-guard");
});

// The daily review sums each run's own github-reads.jsonl, so a copy of the
// tick's file would count the tick's requests a second time under its worker.
test("adopt leaves the tick's GitHub request count with the tick, and keeps the worker's own", (t) => {
  const tick = tickFolder(t, { state: "picked", issue: 12, reason: "Todo" });
  writeFileSync(join(tick.root, READS_FILE), '{"at":"2026-12-12T00:00:00Z","charged":200}\n');
  const fresh = scratch(t, "pbi-worker-");
  const adopted = pbi(["adopt", `--source=${tick.root}`, `--dir=${fresh}`], fresh);
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.equal(existsSync(join(fresh, READS_FILE)), false);
  assert.equal(existsSync(join(fresh, "pbi", "pick.json")), true);
  const own = scratch(t, "pbi-worker-");
  const ownReads = '{"at":"2026-12-12T00:01:00Z","charged":3}\n';
  writeFileSync(join(own, READS_FILE), ownReads);
  pbi(["adopt", `--source=${tick.root}`, `--dir=${own}`], own);
  assert.equal(readFileSync(join(own, READS_FILE), "utf8"), ownReads);
});

test("adopt refuses a tick that chose no root, and its own folder", (t) => {
  const tick = tickFolder(t, { state: "idle", issue: null, reason: "no root waits" });
  const own = scratch(t, "pbi-worker-");
  const refused = pbi(["adopt", `--source=${tick.root}`, `--dir=${own}`], own);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /chose no root \(idle: no root waits\)/u);
  const same = pbi(["adopt", `--source=${own}`, `--dir=${own}`], own);
  assert.match(same.stderr, /must be the tick's/u);
});

test("work starts no worker for a pick that took no root", (t) => {
  const { root, dir } = tickFolder(t, { state: "idle", issue: null, reason: "no root waits" });
  const result = pbi(
    ["work", "--queue=refine", "--workflow=pbi-refine-queue", `--dir=${dir}`, `--source=${root}`],
    root,
    { WORKFLOW_ID: "93027d50-0000" },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /chose no root \(idle\), so there is no worker to start/u);
});
