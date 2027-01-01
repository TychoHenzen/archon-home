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

const REFERENCE =
  /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d+)\b|([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)\b|(?:#|\b(?:PR|pull request|issue)\s+#?)(\d+)\b/giu;
const PARK_LIMIT = 100;

export function itemState(run, repository, number) {
  const reply = run("gh", ["api", `repos/${repository}/issues/${number}`]);
  if (reply.status !== 0) return { repository, number, state: "unknown" };
  let item;
  try {
    item = JSON.parse(reply.stdout);
  } catch {
    return { repository, number, state: "unknown" };
  }
  if (!item || typeof item.state !== "string") return { repository, number, state: "unknown" };
  return {
    repository,
    number,
    kind: item.pull_request ? "pull request" : "issue",
    state: item.state,
    merged: Boolean(item.pull_request?.merged_at),
    title: clip(item.title, 120),
  };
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

function referencesOf({ repository, issue, blocked, unblocksWhen }) {
  const references = [];
  for (const match of `${blocked}\n${unblocksWhen}`.matchAll(REFERENCE)) {
    const qualifiedRepository = match[1] ? `${match[1]}/${match[2]}` : match[4] ?? repository;
    const number = Number(match[1] ? match[3] : match[4] ? match[5] : match[6]);
    if (!positive(number) || (qualifiedRepository === repository && number === issue)) continue;
    if (!references.some((reference) => reference.repository === qualifiedRepository && reference.number === number)) {
      references.push({ repository: qualifiedRepository, number });
    }
  }
  return references.slice(0, 6);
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
