// The lock that keeps two runs from syncing the live pack at the same time.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { MINUTE } from "./pack-copy.mjs";

// A fetch and a fast-forward take seconds, so a lock this old is a dead run's.
export const STALE_LOCK_MS = 10 * MINUTE;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows refuses to rename a folder for a moment while another process,
// such as a virus scanner, has something in it open.
function renameSoon(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return true;
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 4) {
        return false;
      }
      pause(100);
    }
  }
}

// Whether this run made the lock, which another run's holding it prevents.
function created(lock, token) {
  try {
    mkdirSync(lock);
    mkdirSync(join(lock, token));
    return true;
  } catch (error) {
    if (error.code === "ENOENT") {
      throw error;
    }
    return false;
  }
}

// How old the lock is, or null when it is gone.
function ageOf(lock, now) {
  try {
    return now() - statSync(lock).mtimeMs;
  } catch {
    return null;
  }
}

// Removes a dead run's lock, which only the one run that can rename it away
// does. Returns whether this run did.
function dropStale(lock, token) {
  const moved = `${lock}.stale-${token}`;
  if (!renameSoon(lock, moved)) {
    return false;
  }
  rmSync(moved, { recursive: true, force: true });
  return true;
}

const heldByOthers = (age, lock, token) => age < STALE_LOCK_MS || !dropStale(lock, token);

// The lock is a folder, and its owner's token is an empty folder inside it,
// so the lock holds no file anything could keep open. Returns the token when
// this process took the lock, or null when another run holds it. A lock
// older than STALE_LOCK_MS is a dead run's: it is renamed away first, which
// only one run can do, and only then removed. Any refusal other than "not
// there" counts as held: on Windows a folder being removed answers EPERM.
export function takeLock(lock, now) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (created(lock, token)) {
      return token;
    }
    const age = ageOf(lock, now);
    if (age !== null && heldByOthers(age, lock, token)) {
      return null;
    }
  }
  return null;
}

// Lets go of the lock only while it is still this run's.
export function releaseLock(lock, token) {
  if (existsSync(join(lock, token))) {
    rmSync(lock, { recursive: true, force: true });
  }
}
