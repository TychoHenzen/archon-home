// The lock that keeps two queue runs from updating dod-guard's queue copy
// (dod-guard-copy.mjs) at once: git refuses two fetches or fast-forwards in
// one clone at once, and the queues of every repository start together.
// It is a folder, which mkdir makes or finds there in one step.
import { mkdirSync, rmSync, statSync } from "node:fs";

// ASSUMPTION: an update holds the lock for seconds and a first clone for
// about a minute, and on a connection that hangs at most eight (network.mjs
// GIT_MS, twice), so a lock older than ten minutes is a dead run's. An hour
// outlasts a dozen runs that each hang once. The nodes that take the lock have
// a timeout far longer (network.test.mjs).
const LOCK_TIMES = { waitMs: 60 * 60_000, staleMs: 10 * 60_000 };

const pause = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// How long `lock` has been held, or 0 when the run that held it let go
// between this run's two looks.
function heldFor(lock, now) {
  try {
    return now() - statSync(lock).mtimeMs;
  } catch {
    return 0;
  }
}

// True when this process made `folder`, false when it was already there.
function made(folder) {
  try {
    mkdirSync(folder);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") {
      throw error;
    }
    return false;
  }
}

// Removes `lock` if it is still stale. Two waiters can judge one lock stale
// at once, and by the time the second acts, the first may hold a new lock
// at the same path. So the lock is judged again, and removed, only while
// this waiter holds `<lock>.break`, which one waiter holds at a time and
// only for that look. A break folder that a dead waiter left is removed
// once it is stale, and the lock is judged on a later look.
export function breakStale(lock, { staleMs, now }) {
  const breaker = `${lock}.break`;
  if (!made(breaker)) {
    if (heldFor(breaker, now) > staleMs) {
      rmSync(breaker, { recursive: true, force: true });
    }
    return;
  }
  try {
    if (heldFor(lock, now) > staleMs) {
      rmSync(lock, { recursive: true, force: true });
    }
  } finally {
    rmSync(breaker, { recursive: true, force: true });
  }
}

function busy(lock, since) {
  const seconds = Math.round(since / 1000);
  return new Error(
    `another queue run has held ${lock} for ${seconds} seconds while it ` +
      "updates dod-guard's queue copy, so this run stopped before any " +
      "session; the next run tries again",
  );
}

// One look at a lock another process holds: break it if it is stale, stop
// once `deadline` has passed, or wait a second.
function waitOnce(lock, { deadline, staleMs, now }) {
  const since = heldFor(lock, now);
  if (since > staleMs) {
    breakStale(lock, { staleMs, now });
    return;
  }
  if (now() > deadline) {
    throw busy(lock, since);
  }
  pause(1000);
}

// Runs `work` while this process holds `lock`, waiting at most `waitMs` for
// another process to let go of it.
export function withLock(lock, work, times = {}) {
  const { waitMs, staleMs, now = Date.now } = { ...LOCK_TIMES, ...times };
  const deadline = now() + waitMs;
  while (!made(lock)) {
    waitOnce(lock, { deadline, staleMs, now });
  }
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
