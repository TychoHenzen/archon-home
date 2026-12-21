// A queue stage's first switch in a run's checkout fails when a killed git
// process left an empty index.lock in the checkout's git folder, and the
// issue was held until someone deleted the file by hand (#227). The owner
// chose that the queue removes it and carries on. Only an empty index.lock
// counts as leftover: a lock with content, a lock for a ref, and a lock that
// a running git process holds all stay where they are, and the switch stops
// as it did before.
//
// A git process holds an empty lock only for the moment between creating it
// and writing the index, and a platform cannot always say whether a process
// has the file open (lock-holders.mjs). So a lock younger than GRACE_MS is
// waited for first, which lets its holder finish and remove it itself.
import { rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { isHeld } from "./lock-holders.mjs";
import { git } from "./refs.mjs";

export const GRACE_MS = 10_000;

// How long an empty file has existed, or -1 for no file or one with content.
function emptyAge(file) {
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.size === 0 ? Date.now() - stat.mtimeMs : -1;
  } catch {
    return -1;
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// True once the file is empty and older than `grace`, false when it is gone
// or has content by then.
function leftover(file, grace) {
  let age = emptyAge(file);
  while (age >= 0 && age < grace) {
    sleep(Math.min(250, grace - age));
    age = emptyAge(file);
  }
  return age >= 0;
}

// Removes the file, or says it could not: a platform that refuses to delete
// a file another process holds open reports it here.
function removed(file) {
  try {
    rmSync(file);
    return true;
  } catch {
    return false;
  }
}

// Returns the note for the run's log: the lock file it removed, or "" when
// there was none to remove.
export function clearLeftoverLock(repo, { grace = GRACE_MS } = {}) {
  const file = resolve(repo, git(repo, ["rev-parse", "--absolute-git-dir"]), "index.lock");
  if (!leftover(file, grace) || isHeld(file) || !removed(file)) {
    return "";
  }
  return `Removed the empty leftover lock file ${file}, which no running git process held.`;
}

// Runs `work`, which comes after the removal, and adds `note` to the message of
// an error it throws, so a stop still says that the queue deleted a file.
export function withNote(note, work) {
  try {
    return work();
  } catch (error) {
    if (!note) {
      throw error;
    }
    throw new Error(`${error.message} ${note}`, { cause: error });
  }
}

// pbi-step's unlock node, before a stage whose session switches branches itself.
runCli({
  url: import.meta.url,
  name: "index-lock.mjs",
  required: ["repo"],
  commands: {
    clear: ({ repo }) => clearLeftoverLock(repo) || "There was no empty leftover index.lock to remove.",
  },
});
