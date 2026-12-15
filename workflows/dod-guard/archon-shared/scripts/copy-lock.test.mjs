// The lock that keeps two queue runs from updating dod-guard's queue copy at
// once, also after a run died holding it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { existsSync, mkdirSync, readFileSync, utimesSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { breakStale, withLock } from "./copy-lock.mjs";
import { scratch } from "./testing.mjs";

const LOCK_URL = new URL("./copy-lock.mjs", import.meta.url).href;
const TIMES = { staleMs: 10 * 60_000, now: Date.now };

// Each look at this clock is a minute later and the wait limit is three
// minutes, so a refusal that never clears ends the wait after a few looks,
// whatever limit a real run takes.
function shortWait() {
  let at = Date.now();
  return { now: () => (at += 60_000), waitMs: 3 * 60_000 };
}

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

const REFUSALS = {
  EPERM: "operation not permitted",
  EACCES: "permission denied",
  EBUSY: "resource busy or locked",
};

// Makes mkdir of `folder` fail with `code` the first `times` times, as Windows
// does while another process removes the folder, and work as usual after.
// Returns the list that each mkdir of `folder` adds its answer to.
function refuseMkdir(t, folder, code, times) {
  const real = fs.mkdirSync;
  const asked = [];
  fs.mkdirSync = (path, ...rest) => {
    if (path !== folder) {
      return real(path, ...rest);
    }
    asked.push(asked.length < times ? code : "made");
    if (asked.length <= times) {
      const message = `${code}: ${REFUSALS[code]}, mkdir '${path}'`;
      throw Object.assign(new Error(message), { code, path, syscall: "mkdir" });
    }
    return real(path, ...rest);
  };
  // withLock reads mkdirSync as a named import, which only follows `fs` once
  // the builtin's exports are synced.
  syncBuiltinESMExports();
  t.after(() => {
    fs.mkdirSync = real;
    syncBuiltinESMExports();
  });
  return asked;
}

// E1 and E2: Windows refuses the lock folder for a moment while another
// process removes it, and the waiter tries again.
for (const code of Object.keys(REFUSALS)) {
  test(`a first ${code} answer for the lock folder is waited out`, (t) => {
    const lock = lockIn(t);
    const asked = refuseMkdir(t, lock, code, 1);
    const held = [];
    const result = withLock(lock, () => {
      held.push(existsSync(lock));
      return "ran";
    });
    assert.equal(result, "ran");
    assert.deepEqual(asked, [code, "made"]);
    assert.deepEqual(held, [true], "the work ran once, holding the lock");
    assert.equal(existsSync(lock), false);
  });
}

// E3: a refusal that never clears is no busy lock, so the wait ends with it.
test("an EPERM answer that never clears ends the wait with its own error", (t) => {
  const lock = lockIn(t);
  const asked = refuseMkdir(t, lock, "EPERM", Infinity);
  let ran = false;
  assert.throws(
    () =>
      withLock(lock, () => {
        ran = true;
      }, shortWait()),
    (error) => {
      assert.equal(error.code, "EPERM");
      assert.match(error.message, /EPERM: operation not permitted, mkdir/u);
      assert.ok(error.message.includes(lock), error.message);
      assert.doesNotMatch(error.message, /another queue run/u);
      return true;
    },
  );
  assert.ok(asked.length > 1, "the waiter tried again before it stopped");
  assert.equal(ran, false);
  assert.equal(existsSync(lock), false);
});

// The break folder is removed by the waiter that held it, as the lock is by
// the waiter that broke it, so mkdir of it can fail the same way.
test("a first EPERM answer for the break folder is waited out", (t) => {
  const lock = lockIn(t, 20 * 60_000);
  const asked = refuseMkdir(t, `${lock}.break`, "EPERM", 1);
  assert.equal(withLock(lock, () => "ran", { waitMs: 60_000 }), "ran");
  assert.deepEqual(asked, ["EPERM", "made"]);
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(`${lock}.break`), false);
});

test("an EACCES answer for the break folder that never clears ends the wait", (t) => {
  const lock = lockIn(t, 20 * 60_000);
  refuseMkdir(t, `${lock}.break`, "EACCES", Infinity);
  assert.throws(
    () => withLock(lock, () => "ran", shortWait()),
    /EACCES: permission denied, mkdir .*update\.lock\.break/u,
  );
  assert.equal(existsSync(lock), true, "the stale lock stays");
});

test("an error that is no race still throws with its message", (t) => {
  const lock = join(scratch(t, "lock-"), "missing", "update.lock");
  let ran = false;
  assert.throws(
    () =>
      withLock(lock, () => {
        ran = true;
      }),
    /ENOENT: no such file or directory, mkdir .*update\.lock/u,
  );
  assert.equal(ran, false);
});
