import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { isGone, lostStarts, recoverCommand } from "./lost-starts.mjs";

const HOST = "Laptop";
const DEAD = 101;
const ALIVE = 202;
const look = { host: HOST, gone: (pid) => pid === DEAD };

// A stand-in archon.db with one row for each start: [binding, status, process].
function database(t, starts) {
  const path = join(scratch(t), "archon.db");
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE remote_agent_start_receipt_bindings (receipt_id TEXT, binding_id TEXT, host_id TEXT, " +
      "preparation_status TEXT, preparation_owner TEXT, preparation_process TEXT, created_at TEXT, updated_at TEXT DEFAULT (datetime('now')))",
  );
  const add = db.prepare(
    "INSERT INTO remote_agent_start_receipt_bindings (receipt_id, binding_id, host_id, preparation_status, " +
      "preparation_owner, preparation_process, created_at) VALUES (?, ?, 'local', ?, ?, ?, ?)",
  );
  starts.forEach(([binding, status, owner], index) => {
    add.run(`r-${binding}`, binding, status, `o-${binding}`, owner && JSON.stringify(owner), `2026-12-17 0${index}:00:00`);
  });
  db.close();
  return path;
}

const on = (pid, host = HOST) => ({ host, pid });

test("only a start under way on this machine whose process is gone is lost", (t) => {
  const path = database(t, [
    ["dead", "preparing", on(DEAD, "LAPTOP")],
    ["working", "preparing", on(ALIVE)],
    ["done", "complete", on(DEAD)],
    ["elsewhere", "preparing", on(DEAD, "other")],
    ["unnamed", "preparing", null],
  ]);
  assert.deepEqual(lostStarts(path, look), [{ receipt: "r-dead", binding: "dead", owner: "o-dead", host: "local" }]);
});

test("a live process is not gone", () => {
  assert.equal(isGone(process.pid), false);
});

// `calls` holds the resets asked of Archon, without the reads of its version.
function recovery(t, starts, { status = 0, version = "0.20.2" } = {}) {
  const dir = scratch(t);
  const calls = [];
  const drained = [];
  const run = (file, args) => {
    if (args[0] === "version") return { status: 0, stdout: `Archon CLI v${version}\n` };
    calls.push([file, ...args]);
    return { status, stderr: "someone else reset it" };
  };
  const seams = { ...look, path: database(t, starts), run, drain: (host) => drained.push(host) };
  return { dir, calls, drained, seams };
}

const TWO = [
  ["a", "preparing", on(DEAD)],
  ["b", "preparing", on(DEAD)],
];

test("recover resets each lost start with its own owner and drains them once", (t) => {
  const { dir, calls, drained, seams } = recovery(t, TWO);
  assert.equal(recoverCommand({ dir }, seams), "");
  assert.deepEqual(calls, [
    ["archon", "trigger", "recover-preparation", "--receipt", "r-a", "--binding", "a", "--owner", "o-a", "--yes"],
    ["archon", "trigger", "recover-preparation", "--receipt", "r-b", "--binding", "b", "--owner", "o-b", "--yes"],
  ]);
  assert.deepEqual(drained, ["local"]);
});

// Archon 0.20.2 answered the bare words of 0.19 with "does not apply to this
// command", and four lost starts stayed under way on 2026-12-28.
test("an Archon older than 0.20 is given the receipt and the binding as bare words", (t) => {
  const { dir, calls, seams } = recovery(t, TWO.slice(0, 1), { version: "0.19.0" });
  recoverCommand({ dir }, seams);
  assert.deepEqual(calls, [["archon", "trigger", "recover-preparation", "r-a", "a", "--owner", "o-a", "--yes"]]);
});

test("a start Archon would not reset does not fail the run, and nothing is drained", (t) => {
  const { dir, calls, drained, seams } = recovery(t, TWO, { status: 1 });
  assert.equal(recoverCommand({ dir }, seams), "");
  assert.equal(calls.length, 2);
  assert.deepEqual(drained, []);
});

test("a reset start whose drain died is drained again, and one that just fired is left alone", (t) => {
  const { dir, calls, drained, seams } = recovery(t, [["a", "pending", null]]);
  recoverCommand({ dir }, seams);
  assert.deepEqual(drained, []);
  const db = new DatabaseSync(seams.path);
  db.exec("UPDATE remote_agent_start_receipt_bindings SET updated_at = datetime('now', '-11 minutes')");
  db.close();
  recoverCommand({ dir }, seams);
  assert.deepEqual(drained, ["local"]);
  assert.deepEqual(calls, []);
});

test("a dry run and a machine short of room reset nothing", (t) => {
  const { dir, calls, seams } = recovery(t, TWO);
  recoverCommand({ dir, "dry-run": "true" }, seams);
  mkdirSync(join(dir, "dispatch"));
  writeFileSync(join(dir, "dispatch", "room.json"), JSON.stringify({ short: "low on disk" }));
  recoverCommand({ dir }, seams);
  assert.deepEqual(calls, []);
});

test("without a database there is nothing to recover", (t) => {
  const dir = scratch(t);
  assert.equal(recoverCommand({ dir }, { ...look, path: join(dir, "none.db") }), "");
});
