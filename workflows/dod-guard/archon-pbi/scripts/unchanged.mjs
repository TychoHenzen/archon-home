// The shared snapshot cache for the repository's refine, build and merge
// queues. The change query detects edits, pushes, Project status/membership,
// open pulls and blocker/sub-issue counts without reading the full Project.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
export { PROBE_QUERY, probe } from "./change-probe.mjs";

// ASSUMPTION: a change the watch cannot show, such as a comment edited in place, is seen within two hours:
// a snapshot that old has every active issue read again (changes.mjs), and never the whole Project. A
// snapshot is never trusted past the local date it was taken on, because the classifier reads today's date.
export const MAX_AGE_MS = 2 * 3600 * 1000;

// The folder the saved snapshots live in, one file per repository, or "" when PBI_SNAPSHOT_CACHE=off
// turns them off (every fire then reads the whole Project). The same folders as dod-guard's ETag store
// (snapshot-conditional.mjs), under a name of its own.
export function storeDir(env = process.env) {
  const named = env.PBI_SNAPSHOT_CACHE;
  if (named === "off") {
    return "";
  }
  if (named) {
    return named;
  }
  const base = env.LOCALAPPDATA || env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "archon-pbi", "snapshots");
}

// Earlier entries could pair a new watch with missing Backlog snapshot rows.
// A cache version change costs one fresh read per repository, not a mutation.
const CACHE_VERSION = 1;

const fileOf = (dir, repository) => join(dir, `${String(repository).toLowerCase().replace("/", "__")}.json`);

const currentEntry = (entry, repository) => entry?.version === CACHE_VERSION && entry.repository === repository;

// The saved entry for the repository, or null. One that is missing or does not read only costs a full
// read, so every failure reads as none.
export function readStored(dir, repository) {
  try {
    const entry = JSON.parse(readFileSync(fileOf(dir, repository), "utf8"));
    return currentEntry(entry, repository) && entry.snapshot && Array.isArray(entry.verdicts) ? entry : null;
  } catch {
    return null;
  }
}

// Saves `entry` through a partial file renamed into place, so a queue that reads it at the same moment
// sees the old entry or the new one, never half of either. A write that fails costs the next fire one
// full read, so it only goes to the run's log.
export function storeEntry(dir, entry) {
  const file = fileOf(dir, entry.repository);
  const partial = `${file}.${process.pid}.partial`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(partial, JSON.stringify({ ...entry, version: CACHE_VERSION }));
    renameSync(partial, file);
  } catch (error) {
    rmSync(partial, { force: true });
    process.stderr.write(`pick could not save the Project snapshot for the next fire: ${error.message}\n`);
  }
}

const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);

// How old `entry`'s snapshot is at `now`, or null when it was taken in the future by this machine's clock.
function ageOf(entry, now) {
  const age = now - Date.parse(entry.at);
  return age >= 0 ? age : null;
}

// Whether the fire can judge what changed against `entry`: it is a snapshot of today, and the query read.
// `probed` is probe's answer, or null when the query failed, and then nothing is current.
export function comparable(entry, probed, { now, today }) {
  return Boolean(entry && probed && entry.on === today && ageOf(entry, now) !== null);
}

// Whether `entry`'s snapshot is old enough that the fire reads every active item again, to see what the
// watch cannot (MAX_AGE_MS).
export const isAged = (entry, now) => ageOf(entry, now) >= MAX_AGE_MS;

// Whether the query reads the same as when the entry's snapshot was taken. An entry saved without a watch
// never reads the same.
export const unchanged = (entry, probed) =>
  sameJson(entry.fingerprint, probed.fingerprint) && entry.watch !== undefined && sameJson(entry.watch, probed.watch);
