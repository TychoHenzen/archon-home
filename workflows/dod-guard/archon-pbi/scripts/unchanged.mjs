// Whether GitHub changed since the last Project snapshot a queue of the repository took, read in one
// GraphQL query whatever the Project's size. Each queue fire used to take the whole snapshot before it
// knew whether it had any work: about 200 GitHub requests, and on 2026-12-02 the fires ran the owner's
// hourly budget out. In the day to 2026-12-10, 317 of the 420 fires that found nothing to do read a
// Project whose every page GitHub confirmed unchanged since the last snapshot. So the pick keeps that
// snapshot, shared by the repository's three queues, and reads it again only when this query says
// something changed (pick-queue.mjs pickQueue).
//
// What the query reads, and the change each value shows:
// - the newest update of an issue and of a pull request, with their counts: a comment, an edit, a label,
//   a close or reopen, a review, a push to a pull request, a new or deleted issue;
// - the repository's last push and its branch count: a branch pushed, made or deleted;
// - each linked Project's last update and its item count: an item added, removed, moved or given another
//   Status. An item's change does not update its issue, but it does update the Project: on all four of
//   the owner's Projects on 2026-12-10 the Project's updatedAt was its newest item's.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";

export const PROBE_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pushedAt
    refs(refPrefix: "refs/heads/", first: 0) { totalCount }
    issues(first: 1, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { number updatedAt } }
    pullRequests(first: 1, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { number updatedAt } }
    projectsV2(first: 10) { totalCount nodes { number updatedAt items(first: 0) { totalCount } } }
  }
}`;

// ASSUMPTION: a saved snapshot is trusted for two hours at most. Some changes may not show in the query:
// a sub-issue or a blocker linked with no other edit to either issue, and a blocker in another repository
// closing (none of the four Projects had one on 2026-12-10). The age bounds how long a queue waits on
// such a change, at the cost of one full read per repository every two hours. A snapshot is never
// trusted past the local date it was taken on either, because the classifier reads today's date.
export const MAX_AGE_MS = 2 * 3600 * 1000;

const ghRead = ghCalls({ failure: (args, said) => `gh could not read what changed on GitHub: ${said}` });

const newest = ({ totalCount, nodes }) => ({ count: totalCount, newest: nodes?.[0] ?? null });

// What the query read, as one value that compares equal only when nothing it shows has changed. Throws
// when gh fails or GitHub answers without the repository.
export function probe(repository, { gh = ghRead } = {}) {
  const [owner, name] = String(repository).split("/");
  const args = ["api", "graphql", "-f", `query=${PROBE_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
  const found = JSON.parse(gh(args))?.data?.repository;
  if (!found) {
    throw new Error(`GitHub answered the change query for ${repository} without the repository`);
  }
  return {
    pushedAt: found.pushedAt ?? null,
    branches: found.refs?.totalCount ?? null,
    issues: newest(found.issues ?? {}),
    pullRequests: newest(found.pullRequests ?? {}),
    projects: (found.projectsV2?.nodes ?? []).map(({ number, updatedAt, items }) => ({
      number,
      updatedAt,
      items: items?.totalCount ?? null,
    })),
  };
}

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

const fileOf = (dir, repository) => join(dir, `${String(repository).toLowerCase().replace("/", "__")}.json`);

// The saved entry for the repository, or null. One that is missing or does not read only costs a full
// read, so every failure reads as none.
export function readStored(dir, repository) {
  try {
    const entry = JSON.parse(readFileSync(fileOf(dir, repository), "utf8"));
    return entry?.repository === repository && entry.snapshot && Array.isArray(entry.verdicts) ? entry : null;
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
    writeFileSync(partial, JSON.stringify(entry));
    renameSync(partial, file);
  } catch (error) {
    rmSync(partial, { force: true });
    process.stderr.write(`pick could not save the Project snapshot for the next fire: ${error.message}\n`);
  }
}

// Whether `entry` still shows GitHub as it is now: the query reads the same as when the entry's snapshot
// was taken, on the same local date, less than MAX_AGE_MS ago. `fingerprint` is null when the query
// failed, and then nothing is current.
export function stillCurrent(entry, fingerprint, { now, today }) {
  if (!entry || !fingerprint || entry.on !== today) {
    return false;
  }
  const age = now - Date.parse(entry.at);
  return age >= 0 && age < MAX_AGE_MS && JSON.stringify(entry.fingerprint) === JSON.stringify(fingerprint);
}
