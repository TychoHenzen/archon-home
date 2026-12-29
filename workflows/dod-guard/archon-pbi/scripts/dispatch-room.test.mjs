import assert from "node:assert/strict";
import { test } from "node:test";
import { DISK_RESERVE_MB, LOW_DISK } from "../../archon-shared/scripts/disk.mjs";
import { LOW_MEMORY } from "../../archon-shared/scripts/memory.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { ALERT_AGAIN_MS, checkCommand, shortOfRoom } from "./dispatch-room.mjs";

const NOW = Date.parse("2026-12-17T12:00:00Z");
const ROOMY = { freeMb: DISK_RESERVE_MB * 4, memoryMb: 8192 };

// Runs the check with the machine's answers given, and collects its alerts.
function checker(t) {
  const dir = scratch(t);
  const state = scratch(t);
  const alerts = [];
  const start = (repository, message) => alerts.push({ repository, message });
  const check = (seams = {}, options = {}) =>
    checkCommand({ dir, repository: "o/r", ...options }, { ...ROOMY, state, now: NOW, start, ...seams });
  return { dir, alerts, check };
}

test("a machine with room holds nothing back and alerts nobody", (t) => {
  const { dir, alerts, check } = checker(t);
  assert.equal(shortOfRoom(dir), "");
  check();
  assert.equal(shortOfRoom(dir), "");
  assert.deepEqual(alerts, []);
});

test("short memory holds the stages back without an alert", (t) => {
  const { dir, alerts, check } = checker(t);
  check({ readMemory: () => 335 });
  assert.ok(shortOfRoom(dir).startsWith(LOW_MEMORY));
  assert.deepEqual(alerts, []);
});

test("a Windows memory timeout defers dispatch with a retry reason and no disk alert", (t) => {
  const { dir, alerts, check } = checker(t);
  const timeout = Object.assign(new Error("powershell.exe timed out"), { code: "ETIMEDOUT" });
  check({ readMemory: () => { throw timeout; } });
  assert.match(shortOfRoom(dir), /Windows available commit memory check timed out/u);
  assert.match(shortOfRoom(dir), /next scheduled run/u);
  assert.deepEqual(alerts, []);
});

test("an empty Windows memory reading defers dispatch until the next scheduled run", (t) => {
  const { dir, alerts, check } = checker(t);
  check({ readMemory: () => null });
  assert.match(shortOfRoom(dir), /Windows did not report available commit memory/u);
  assert.match(shortOfRoom(dir), /next scheduled run/u);
  assert.deepEqual(alerts, []);
});

test("a full disk holds the stages back and tells the owner once a day", (t) => {
  const { dir, alerts, check } = checker(t);
  check({ freeMb: 1024 });
  assert.ok(shortOfRoom(dir).startsWith(LOW_DISK));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].repository, "o/r");
  assert.match(alerts[0].message, /^The disk has 1\.0 GB free/u);
  check({ freeMb: 1024, now: NOW + ALERT_AGAIN_MS - 1 });
  assert.equal(alerts.length, 1);
  check({ freeMb: 1024, now: NOW + ALERT_AGAIN_MS });
  assert.equal(alerts.length, 2);
});

test("a disk that had room again and filled up again raises a new alert", (t) => {
  const { alerts, check } = checker(t);
  check({ freeMb: 1024 });
  check();
  check({ freeMb: 1024, now: NOW + 1000 });
  assert.equal(alerts.length, 2);
});

test("a disk that hovers around the reserve alerts once", (t) => {
  const { alerts, check } = checker(t);
  check({ freeMb: DISK_RESERVE_MB - 1 });
  check({ freeMb: DISK_RESERVE_MB + 1 });
  check({ freeMb: DISK_RESERVE_MB - 1, now: NOW + 1000 });
  assert.equal(alerts.length, 1);
});

test("an alert that could not start is tried again, and does not fail the check", (t) => {
  const { dir, alerts, check } = checker(t);
  const broken = () => {
    throw new Error("archon would not start");
  };
  check({ freeMb: 1024, start: broken });
  assert.ok(shortOfRoom(dir).startsWith(LOW_DISK));
  check({ freeMb: 1024 });
  assert.equal(alerts.length, 1);
});

test("a dry run says the disk is full and alerts nobody", (t) => {
  const { dir, alerts, check } = checker(t);
  check({ freeMb: 1024 }, { "dry-run": "true" });
  assert.ok(shortOfRoom(dir).startsWith(LOW_DISK));
  assert.deepEqual(alerts, []);
});
