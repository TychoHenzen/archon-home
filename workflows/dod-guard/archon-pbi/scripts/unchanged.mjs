// Whether GitHub changed since the last Project snapshot a queue of the repository took, read in one
// GraphQL query whatever the Project's size. Each queue fire used to take the whole snapshot before it
// knew whether it had any work: about 200 GitHub requests, and on 2026-12-02 the fires ran the owner's
// hourly budget out. In the day to 2026-12-10, 317 of the 420 fires that found nothing to do read a
// Project whose every page GitHub confirmed unchanged since the last snapshot. So the pick keeps that
// snapshot, shared by the repository's three queues, and reads it again only when this query says
// something changed that could give the queue work (pick-queue.mjs pickQueue).
//
// What the query reads, and the change each value shows. The fingerprint is the first three:
// - the newest update of an issue and of a pull request, with their counts: a comment, an edit, a label,
//   a close or reopen, a review, a push to a pull request, a new or deleted issue;
// - the repository's last push and its branch count: a branch pushed, made or deleted;
// - each linked Project's last update and its item count: an item added, removed, moved or given another
//   Status. An item's change does not update its issue, but it does update the Project: on all four of
//   the owner's Projects on 2026-12-10 the Project's updatedAt was its newest item's.
// The watch is what the pick judges a change by, and it reads what the fingerprint cannot name (changes.mjs):
// - the open pull requests, whose set decides every root's merge readiness;
// - each Project item that is not Done, with its Status, state, comment count, parent, and its counts of
//   sub-issues and blockers. A sub-issue or a blocker linked, or a blocker in another repository closed,
//   updates neither issue, so only these counts show it. A Done item cannot give any queue work until it
//   moves, and moving it puts it among these.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { readChange } from "./change-read.mjs";

// How many open pull requests and active Project items one read of the query lists. A repository with
// more has nothing the pick can judge a change by, and it reads the whole Project.
const LIST = 100;

export const PROBE_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pushedAt
    refs(refPrefix: "refs/heads/", first: 0) { totalCount }
    issues(first: 1, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { number updatedAt } }
    pullRequests(first: 1, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { number updatedAt } }
    openPulls: pullRequests(states: OPEN, first: ${LIST}) { totalCount nodes { number headRefName isCrossRepository } }
    projectsV2(first: 10) {
      totalCount
      nodes {
        number
        updatedAt
        items(first: 0) { totalCount }
        active: items(first: ${LIST}, query: "-status:Done") {
          totalCount
          nodes {
            status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
            content {
              __typename
              ... on Issue {
                number
                state
                updatedAt
                comments { totalCount }
                parent { number }
                subIssuesSummary { total }
                issueDependenciesSummary { blockedBy totalBlockedBy }
              }
              ... on PullRequest { number state updatedAt }
            }
          }
        }
      }
    }
  }
}`;

// ASSUMPTION: a change the watch cannot show, such as a comment edited in place, is seen within two hours:
// a snapshot that old has every active issue read again (changes.mjs), and never the whole Project. A
// snapshot is never trusted past the local date it was taken on, because the classifier reads today's date.
export const MAX_AGE_MS = 2 * 3600 * 1000;

const newest = ({ totalCount, nodes }) => ({ count: totalCount, newest: nodes?.[0] ?? null });

// Whether GitHub listed all of `list`, which it cuts at the page size the query asks for.
const listedWhole = (list) => Array.isArray(list?.nodes) && list.totalCount <= list.nodes.length;

// The facts the watch keeps of an issue behind an active item: its comments, parent, and the counts of its
// sub-issues and blockers.
function issueFacts(content) {
  const summary = content.issueDependenciesSummary ?? {};
  return {
    comments: content.comments?.totalCount ?? null,
    parent: content.parent?.number ?? null,
    children: content.subIssuesSummary?.total ?? null,
    blockedBy: summary.blockedBy ?? null,
    blockers: summary.totalBlockedBy ?? null,
  };
}

// One active Project item as the watch keeps it, or null for an item with no issue or pull request behind
// it, which no queue takes.
function activeItem(project, { status, content }) {
  if (!Number.isInteger(content?.number)) {
    return null;
  }
  const { number, state, updatedAt, __typename: kind } = content;
  const item = { project, number, kind, status: status?.name ?? null, state: state ?? null };
  const seen = { ...item, updatedAt: updatedAt ?? null };
  return kind === "Issue" ? { ...seen, ...issueFacts(content) } : seen;
}

const byNumber = (left, right) => left.number - right.number;

// The open pull requests the query listed, sorted so two reads compare equal, or null when GitHub cut the
// list at the page size and the pick cannot judge a change against it.
function pullsOf({ openPulls }) {
  if (!listedWhole(openPulls)) {
    return null;
  }
  const pull = ({ number, headRefName, isCrossRepository: cross }) => ({ number, head: headRefName, cross });
  return openPulls.nodes.map(pull).sort(byNumber);
}

// The active items of every linked Project, sorted, or null when GitHub cut a Project's list.
function itemsOf({ projectsV2 }) {
  const projects = projectsV2?.nodes ?? [];
  if (!projects.every(({ active }) => listedWhole(active))) {
    return null;
  }
  const items = projects.flatMap(({ number, active }) => active.nodes.map((node) => activeItem(number, node)));
  return items.filter(Boolean).sort((left, right) => left.project - right.project || left.number - right.number);
}

const fingerprintOf = (found) => ({
  pushedAt: found.pushedAt ?? null,
  branches: found.refs?.totalCount ?? null,
  issues: newest(found.issues ?? {}),
  pullRequests: newest(found.pullRequests ?? {}),
  projects: (found.projectsV2?.nodes ?? []).map(({ number, updatedAt, items }) => ({
    number,
    updatedAt,
    items: items?.totalCount ?? null,
  })),
});

// What the query read: the `fingerprint` that compares equal only when nothing it shows has changed, and
// the `watch`. Throws when gh fails or GitHub answers without the repository.
export function probe(repository, options = {}) {
  const [owner, name] = String(repository).split("/");
  const args = ["api", "graphql", "-f", `query=${PROBE_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
  const found = JSON.parse(readChange(args, options))?.data?.repository;
  if (!found) {
    throw new Error(`GitHub answered the change query for ${repository} without the repository`);
  }
  const watch = { branches: found.refs?.totalCount ?? null, pulls: pullsOf(found), items: itemsOf(found) };
  return { fingerprint: fingerprintOf(found), watch };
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

// Earlier entries could pair a new watch with missing Backlog snapshot rows.
// A cache version change costs one fresh read per repository, not a mutation.
const CACHE_VERSION = 1;

const fileOf = (dir, repository) => join(dir, `${String(repository).toLowerCase().replace("/", "__")}.json`);

// The saved entry for the repository, or null. One that is missing or does not read only costs a full
// read, so every failure reads as none.
export function readStored(dir, repository) {
  try {
    const entry = JSON.parse(readFileSync(fileOf(dir, repository), "utf8"));
    const current = entry?.version === CACHE_VERSION && entry.repository === repository;
    return current && entry.snapshot && Array.isArray(entry.verdicts) ? entry : null;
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
