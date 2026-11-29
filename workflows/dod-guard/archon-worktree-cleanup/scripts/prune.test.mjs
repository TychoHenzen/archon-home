import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { guardRunPath, IDLE_DAYS, pruneRuns, removeTree, runFolders } from "./prune.mjs";

const DAY_MS = 86_400_000;
// Every file a test writes is new, so a clock IDLE_DAYS and a day ahead makes
// all of it idle without touching any timestamps, a junction's included.
const LATER = () => Date.now() + (IDLE_DAYS + 1) * DAY_MS;

// An Archon home's workspaces folder, with the run folders of one project.
function workspaces(t) {
  const root = scratch(t, "prune-");
  const ws = join(root, "workspaces");
  mkdirSync(join(ws, "o", "p", "source"), { recursive: true });
  return { root, ws };
}

function runFolder(ws, run, { project = ["o", "p"], files = { "result.json": "{}\n" } } = {}) {
  const path = join(ws, ...project, "artifacts", "runs", run);
  mkdirSync(path, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(path, name, ".."), { recursive: true });
    writeFileSync(join(path, name), text);
  }
  return path;
}

// Archon's `workflow get <id> --json`, answered from `records`: a status, a
// whole record, or a raw reply. `workflow status --all --json` lists `live`.
// Only the get calls are recorded.
function fakeArchon(records, live = []) {
  const calls = [];
  const archon = (args) => {
    if (args.join(" ") === "workflow status --all --json") {
      return { status: 0, stdout: JSON.stringify({ runs: live, scopeFallback: false }), stderr: "" };
    }
    calls.push(args.join(" "));
    assert.deepEqual([args[0], args[1], args[3]], ["workflow", "get", "--json"]);
    const id = args[2];
    const entry = records[id];
    if (entry === undefined) {
      return { status: 1, stdout: JSON.stringify({ ok: false, runId: id, error: "not_found" }), stderr: "" };
    }
    if (entry.reply) return entry.reply;
    const record = typeof entry === "string" ? { id, status: entry } : { id, ...entry };
    return { status: 0, stdout: JSON.stringify(record), stderr: "" };
  };
  return { archon, calls };
}

test("a finished run's idle folder goes, and a running or paused run's stays", (t) => {
  const { ws } = workspaces(t);
  const done = randomUUID();
  const failed = randomBytes(16).toString("hex");
  const cancelled = randomUUID();
  const running = randomUUID();
  const paused = randomUUID();
  const paths = Object.fromEntries([done, failed, cancelled, running, paused].map((id) => [id, runFolder(ws, id)]));
  const { archon } = fakeArchon({ [done]: "completed", [failed]: "failed", [cancelled]: "cancelled", [running]: "running", [paused]: "paused" });

  const report = pruneRuns({ archon, workspaces: ws, now: LATER() });

  for (const id of [done, failed, cancelled]) assert.equal(existsSync(paths[id]), false, `${id} should be gone`);
  for (const id of [running, paused]) assert.equal(existsSync(paths[id]), true, `${id} should stay`);
  assert.deepEqual(report.removed.map(({ run, status }) => `${run} ${status}`).sort(), [`${done} completed`, `${failed} failed`, `${cancelled} cancelled`].sort());
  assert.deepEqual(report.kept.map(({ run, reason }) => `${run} ${reason}`).sort(), [`${running} the run is running`, `${paused} the run is paused`].sort());
  assert.deepEqual(report.failed, []);
  assert.equal(report.bytes, 9);
  assert.equal(existsSync(join(ws, "o", "p", "source")), true);
});

test("a finished run's folder written to within the idle days stays, and Archon is not asked", (t) => {
  const { ws } = workspaces(t);
  const done = randomUUID();
  const path = runFolder(ws, done);
  const { archon, calls } = fakeArchon({ [done]: "completed" });

  const report = pruneRuns({ archon, workspaces: ws, now: Date.now() });

  assert.equal(existsSync(path), true);
  assert.equal(report.recent, 1);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(calls, []);
});

test("a write deep inside an old folder keeps it, though the folder's own time is old", (t) => {
  const { ws } = workspaces(t);
  const done = randomUUID();
  const path = runFolder(ws, done, { files: { "a/b/c.txt": "c\n", "old.txt": "o\n" } });
  const old = new Date(Date.now() - (IDLE_DAYS + 7) * DAY_MS);
  for (const folder of [join(path, "a", "b"), join(path, "a"), join(path, "old.txt"), path]) utimesSync(folder, old, old);
  const { archon, calls } = fakeArchon({ [done]: "completed" });

  const report = pruneRuns({ archon, workspaces: ws, now: Date.now() });

  assert.equal(existsSync(path), true);
  assert.equal(report.recent, 1);
  assert.deepEqual(calls, []);
});

test("a run whose status Archon cannot give stays and is reported", (t) => {
  const { ws } = workspaces(t);
  const broken = randomUUID();
  const strange = randomUUID();
  const elsewhere = randomUUID();
  const paths = [broken, strange, elsewhere].map((id) => runFolder(ws, id));
  const { archon } = fakeArchon({
    [broken]: { reply: { status: 1, stdout: "", stderr: "database is locked" } },
    [strange]: "waiting",
    [elsewhere]: { status: "completed", output_root: join(ws, "o", "other") },
  });

  const report = pruneRuns({ archon, workspaces: ws, now: LATER() });

  for (const path of paths) assert.equal(existsSync(path), true);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(report.failed, []);
  const reasons = Object.fromEntries(report.unknown.map(({ run, reason }) => [run, reason]));
  assert.match(reasons[broken], /database is locked/u);
  assert.match(reasons[strange], /is waiting, which is neither finished nor live/u);
  assert.match(reasons[elsewhere], /not this project/u);
});

test("a finished run that a live run adopted or parents keeps its folder", (t) => {
  const { ws } = workspaces(t);
  const adopted = randomUUID();
  const parent = randomUUID();
  const adoptedByDone = randomUUID();
  const paths = [adopted, parent, adoptedByDone].map((id) => runFolder(ws, id));
  const live = [
    { id: "r-adopter", status: "paused", adopted_from_run_id: adopted, parent_run_id: null },
    { id: "r-child", status: "running", adopted_from_run_id: null, parent_run_id: parent },
    { id: "r-over", status: "completed", adopted_from_run_id: adoptedByDone, parent_run_id: null },
  ];
  const { archon } = fakeArchon({ [adopted]: "completed", [parent]: "cancelled", [adoptedByDone]: "completed" }, live);

  const report = pruneRuns({ archon, workspaces: ws, now: LATER() });

  assert.equal(existsSync(paths[0]), true);
  assert.equal(existsSync(paths[1]), true);
  assert.equal(existsSync(paths[2]), false);
  assert.deepEqual(report.kept.map(({ run, reason }) => `${run} ${reason}`).sort(), [`${adopted} live run r-adopter reads it`, `${parent} live run r-child reads it`].sort());
});

test("when Archon cannot list its live runs, nothing is removed", (t) => {
  const { ws } = workspaces(t);
  const done = randomUUID();
  const path = runFolder(ws, done);
  const archon = (args) =>
    args[1] === "status" ? { status: 1, stdout: "", stderr: "database is locked" } : { status: 0, stdout: JSON.stringify({ id: done, status: "completed" }), stderr: "" };

  assert.throws(() => pruneRuns({ archon, workspaces: ws, now: LATER() }), /archon workflow status failed: database is locked/u);
  assert.equal(existsSync(path), true);
});

test("a folder Archon has no run of goes once idle", (t) => {
  const { ws } = workspaces(t);
  const orphan = randomUUID();
  const path = runFolder(ws, orphan);
  const { archon } = fakeArchon({});

  const report = pruneRuns({ archon, workspaces: ws, now: LATER() });

  assert.equal(existsSync(path), false);
  assert.deepEqual(report.removed.map(({ status }) => status), ["orphan"]);
});

test("a junction inside a run folder is unlinked, and everything behind it survives", (t) => {
  const { root, ws } = workspaces(t);
  const live = join(root, "live-repo");
  mkdirSync(join(live, "src"), { recursive: true });
  writeFileSync(join(live, "src", "main.c"), "int main;\n");
  const done = randomUUID();
  const path = runFolder(ws, done, { files: { "a/deep/file.txt": "x\n", "locked.txt": "ro\n" } });
  symlinkSync(live, join(path, "a", "checkout"), "junction");
  symlinkSync(join(ws, "o", "p", "source"), join(path, "source"), "junction");
  chmodSync(join(path, "locked.txt"), 0o444);
  const { archon } = fakeArchon({ [done]: "completed" });

  const report = pruneRuns({ archon, workspaces: ws, now: LATER() });

  assert.deepEqual(report.failed, []);
  assert.equal(existsSync(path), false);
  assert.equal(readFileSync(join(live, "src", "main.c"), "utf8"), "int main;\n");
  assert.equal(existsSync(join(ws, "o", "p", "source")), true);
  assert.equal(report.removed[0].bytes, 5);
});

test("a run folder reached through a junction is never listed or deleted", (t) => {
  const { root, ws } = workspaces(t);
  // A project folder that is a junction, and a project whose artifacts folder is one.
  const outside = join(root, "outside");
  const viaProject = randomUUID();
  const viaArtifacts = randomUUID();
  const projectTarget = runFolder(outside, viaProject, { project: ["proj"] });
  const artifactsTarget = runFolder(outside, viaArtifacts, { project: ["arts"] });
  symlinkSync(join(outside, "proj"), join(ws, "o", "linked"), "junction");
  mkdirSync(join(ws, "o", "q"));
  symlinkSync(join(outside, "arts", "artifacts"), join(ws, "o", "q", "artifacts"), "junction");
  const { archon, calls } = fakeArchon({ [viaProject]: "completed", [viaArtifacts]: "completed" });

  const report = pruneRuns({ archon, workspaces: ws, now: LATER() });

  assert.equal(existsSync(projectTarget), true);
  assert.equal(existsSync(artifactsTarget), true);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(calls, []);
  // The guard refuses such a path even when handed it directly.
  assert.throws(() => guardRunPath(ws, join(ws, "o", "linked", "artifacts", "runs", viaProject)), /leads to/u);
  assert.throws(() => guardRunPath(ws, join(ws, "o", "p", "source")), /is not <owner>\/<project>\/artifacts\/runs/u);
  assert.throws(() => guardRunPath(ws, join(ws, "o", "p", "artifacts", "runs", "..", "..", "source")), /is not/u);
});

test("an entry of runs/ that is no run id, or no plain folder, is left alone and listed", (t) => {
  const { root, ws } = workspaces(t);
  const runs = join(ws, "o", "p", "artifacts", "runs");
  mkdirSync(join(runs, "notes"), { recursive: true });
  writeFileSync(join(runs, "README.txt"), "hi\n");
  const target = join(root, "target");
  mkdirSync(target);
  const linkId = randomUUID();
  symlinkSync(target, join(runs, linkId), "junction");
  const { archon, calls } = fakeArchon({ [linkId]: "completed" });

  const report = pruneRuns({ archon, workspaces: ws, now: LATER() });

  assert.equal(existsSync(join(runs, "notes")), true);
  assert.equal(existsSync(join(runs, "README.txt")), true);
  assert.equal(existsSync(join(runs, linkId)), true);
  assert.deepEqual(calls, []);
  assert.deepEqual(report.kept.map(({ run, reason }) => `${run}: ${reason}`).sort(), [`${linkId}: not a plain folder`, "README.txt: not a run id", "notes: not a run id"].sort());
  assert.deepEqual(runFolders(ws).folders, []);
});

test("a dry run deletes nothing and counts what would go", (t) => {
  const { root, ws } = workspaces(t);
  const live = join(root, "live");
  mkdirSync(live);
  writeFileSync(join(live, "big.bin"), "x".repeat(1000));
  const done = randomUUID();
  const path = runFolder(ws, done, { files: { "one.txt": "12345", "two/three.txt": "678" } });
  symlinkSync(live, join(path, "link"), "junction");
  const { archon } = fakeArchon({ [done]: "completed" });

  const report = pruneRuns({ archon, workspaces: ws, now: LATER(), dryRun: true });

  assert.equal(existsSync(join(path, "two", "three.txt")), true);
  assert.equal(existsSync(join(path, "link")), true);
  assert.equal(report.dryRun, true);
  assert.deepEqual(report.removed, [{ project: "o/p", run: done, status: "completed", bytes: 8 }]);
  assert.equal(report.bytes, 8);
  assert.deepEqual(removeTree(path, { dryRun: true }), { bytes: 8, errors: [] });
});
