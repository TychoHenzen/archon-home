// The parked issues of the bound repositories, as the digest shows them: each
// park with the comments that came after it, and the issues and pull requests
// its words name.
import { listComments } from "../../archon-pbi/scripts/discoveries.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { clip, positive } from "./decisions.mjs";
import { isWorkflowRecord } from "./workflow-record.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

export const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const REFERENCE = new RegExp(
  [
    String.raw`https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d+)\b`,
    String.raw`([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)\b`,
    String.raw`(?:#|\b(?:PR|pull request|issue)\s+#?)(\d+)\b`,
  ].join("|"),
  "giu",
);
const PARK_LIMIT = 100;

export function itemState(run, repository, number) {
  const reply = run("gh", ["api", `repos/${repository}/issues/${number}`]);
  return itemStateFromReply(reply, repository, number);
}

function itemStateFromReply(reply, repository, number) {
  if (reply.status !== 0) return unknownItem(repository, number);
  const item = parseItem(reply.stdout);
  if (!item || typeof item.state !== "string") return unknownItem(repository, number);
  return {
    repository,
    number,
    kind: item.pull_request ? "pull request" : "issue",
    state: item.state,
    merged: Boolean(item.pull_request?.merged_at),
    title: clip(item.title, 120),
  };
}

function unknownItem(repository, number) {
  return { repository, number, state: "unknown" };
}

function parseItem(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

// The parks on one issue's comments, each with every later comment by someone
// with write access, so the session can see whether the owner answered.
export function parksOn(comments, { repository, issue, title }) {
  return parkedRecords(comments).map((record) => {
    const at = comments.find(({ id }) => id === record.commentId)?.created_at ?? "";
    const after = comments
      .filter((c) => c.id !== record.commentId && TRUSTED.has(c.author_association) && c.created_at > at)
      .map((c) => ({ id: c.id, at: c.created_at, record: isWorkflowRecord(c.body), excerpt: clip(c.body, 600) }));
    return { repository, issue, title, comment: record.commentId, parkedAt: at, blocked: record.blocked, unblocksWhen: record.unblocksWhen, after };
  });
}

function referenceFromMatch(match, repository) {
  if (match[1]) return { repository: `${match[1]}/${match[2]}`, number: Number(match[3]) };
  if (match[4]) return { repository: match[4], number: Number(match[5]) };
  return { repository, number: Number(match[6]) };
}

function referencesOf({ repository, issue, blocked, unblocksWhen }) {
  const matches = [...`${blocked}\n${unblocksWhen}`.matchAll(REFERENCE)];
  const references = matches
    .map((match) => referenceFromMatch(match, repository))
    .filter(({ repository: itemRepository, number }) =>
      positive(number) && (itemRepository !== repository || number !== issue),
    );
  const unique = new Map(
    references.map((reference) => [`${reference.repository}#${reference.number}`, reference]),
  );
  return [...unique.values()].slice(0, 6);
}

function collectionFor(park, runs) {
  const { repository, issue } = park;
  const asks = runs.filter((r) =>
    r.workflow_name === "pbi-ask" && r.metadata?.inputs?.repository === repository &&
    Number(r.metadata?.inputs?.issue) === issue,
  ).map((r) => ({ id: r.id, status: r.status, startedAt: r.started_at }));
  return { ...park, references: [], referencesComplete: false, asks };
}

function collectPark(run, park, { runs, parks, onPark }) {
  const collected = collectionFor(park, runs);
  parks.push(collected);
  onPark(collected);
  collected.references = referencesOf(park).map(({ repository, number }) => itemState(run, repository, number));
  collected.referencesComplete = true;
}

export function parkedIn(run, repository, { runs, onPark = () => {} }) {
  const args = ["search", "issues", "--repo", repository, "--state", "open", "dod-guard-parked",
    "--json", "number,title", "--limit", String(PARK_LIMIT)];
  const found = ghJson(run, args, `searching ${repository} for parked issues`);
  const parks = [];
  for (const { number, title } of found) {
    const issueParks = parksOn(listComments(run, repository, number), { repository, issue: number, title });
    for (const park of issueParks) collectPark(run, park, { runs, parks, onPark });
  }
  return { parks, complete: found.length < PARK_LIMIT };
}
