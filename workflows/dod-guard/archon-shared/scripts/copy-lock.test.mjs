// The lock that keeps two queue runs from updating dod-guard's queue copy at
// once, also after a run died holding it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { breakStale, withLock } from "./copy-lock.mjs";
import { scratch } from "./testing.mjs";

const LOCK_URL = new URL("./copy-lock.mjs", import.meta.url).href;
const TIMES = { staleMs: 10 * 60_000, now: Date.now };

// A lock folder in a scratch folder, made `ageMs` ago when `ageMs` is given.
function lockIn(t, ageMs) {
  const lock = join(scratch(t, "lock-"), "update.lock");
  if (ageMs !== undefined) {
    makeAged(lock, ageMs);
  }
  return lock;
}

function makeAged(folder, ageMs) {
  mkdirSync(folder);
  const at = new Date(Date.now() - ageMs);
  utimesSync(folder, at, at);
}

test("withLock takes over a dead run's lock, and stops a long wait", (t) => {
  const lock = lockIn(t, 20 * 60_000);
  assert.equal(withLock(lock, () => "ran"), "ran");
  assert.equal(existsSync(lock), false);
  mkdirSync(lock);
  assert.throws(
    () => withLock(lock, () => "ran", { waitMs: 0 }),
    /another queue run has held .*update\.lock/u,
  );
  assert.equal(existsSync(lock), true, "the other run's lock stays");
});

test("a waiter that judged a lock stale leaves a newer one", (t) => {
  // The first waiter broke the stale lock and holds a new one by the time
  // the second, which judged the old one stale, acts.
  const lock = lockIn(t, 0);
  breakStale(lock, TIMES);
  assert.equal(existsSync(lock), true, "the new lock stays");
  assert.equal(existsSync(`${lock}.break`), false);
});

test("a waiter leaves a stale lock to the waiter breaking it", (t) => {
  const lock = lockIn(t, 20 * 60_000);
  mkdirSync(`${lock}.break`);
  breakStale(lock, TIMES);
  assert.equal(existsSync(lock), true);
  assert.equal(existsSync(`${lock}.break`), true, "the other waiter's");
});

test("a break folder a dead waiter left goes, and so does the lock", (t) => {
  const lock = lockIn(t, 20 * 60_000);
  makeAged(`${lock}.break`, 20 * 60_000);
  assert.equal(withLock(lock, () => "ran", { waitMs: 5000 }), "ran");
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(`${lock}.break`), false);
});

// A process that waits on `lock` and, once it holds it, fails if another
// process is inside too, then stays inside a moment.
const WAITER = `const [, url, lock, log] = process.argv;
const { withLock } = await import(url);
const { appendFileSync, openSync, closeSync, rmSync } = await import("node:fs");
withLock(lock, () => {
  closeSync(openSync(lock + ".inside", "wx"));
  appendFileSync(log, "in\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  rmSync(lock + ".inside");
}, { waitMs: 60000 });`;

function waiter(lock, log) {
  const args = ["--input-type=module", "-e", WAITER, LOCK_URL, lock, log];
  const child = spawn(process.execPath, args);
  let err = "";
  child.stderr.on("data", (chunk) => {
    err += chunk;
  });
  return new Promise((done) =>
    child.on("close", (code) => done({ code, err })),
  );
}

test("waiters on one stale lock work one at a time", async (t) => {
  const lock = lockIn(t, 20 * 60_000);
  const log = join(scratch(t, "log-"), "inside.log");
  const exits = await Promise.all([1, 2, 3].map(() => waiter(lock, log)));
  for (const { code, err } of exits) {
    assert.equal(code, 0, err);
  }
  assert.equal(readFileSync(log, "utf8"), "in\nin\nin\n");
  assert.equal(existsSync(lock), false);
});
