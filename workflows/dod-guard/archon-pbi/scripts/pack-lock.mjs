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

// The lock is a folder, and its owner's token is an empty folder inside it,
// so the lock holds no file anything could keep open. Returns the token when
// this process took the lock, or null when another run holds it. A lock
// older than STALE_LOCK_MS is a dead run's: it is renamed away first, which
// only one run can do, and only then removed. Any refusal other than "not
// there" counts as held: on Windows a folder being removed answers EPERM.
export function takeLock(lock, now) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(lock);
      mkdirSync(join(lock, token));
      return token;
    } catch (error) {
      if (error.code === "ENOENT") {
        throw error;
      }
    }
    let age = 0;
    try {
      age = now() - statSync(lock).mtimeMs;
    } catch {
      continue;
    }
    if (age < STALE_LOCK_MS) {
      return null;
    }
    const moved = `${lock}.stale-${token}`;
    if (!renameSoon(lock, moved)) {
      return null;
    }
    rmSync(moved, { recursive: true, force: true });
  }
  return null;
}

// Lets go of the lock only while it is still this run's.
export function releaseLock(lock, token) {
  if (existsSync(join(lock, token))) {
    rmSync(lock, { recursive: true, force: true });
  }
}
