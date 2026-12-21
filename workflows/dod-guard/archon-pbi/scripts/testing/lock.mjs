// The leftover lock of #227's tests (index-lock.test.mjs, lock-held.test.mjs).
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../../archon-shared/scripts/testing.mjs";

// Leaves the lock a killed git process would: an empty index.lock in the
// checkout's git folder. Returns its path.
// It is a minute old unless `age` says otherwise, because a lock that a live
// git process holds is young (index-lock.mjs waits for those).
export function leaveLock(repo, content = "", age = 60_000) {
  const lock = lockPath(repo);
  writeFileSync(lock, content);
  const when = new Date(Date.now() - age);
  utimesSync(lock, when, when);
  return lock;
}

export const lockPath = (repo) => join(git(repo, ["rev-parse", "--absolute-git-dir"]), "index.lock");
