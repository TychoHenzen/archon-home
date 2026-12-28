// One GitHub issue, faked for the hold tests: its comments, oldest first, in
// the shape the snapshot keeps them, the questions put to the owner, and gh's
// reads and writes on them as the scripts' seams take them.

import { importDodGuard } from "../../../archon-shared/scripts/dod-guard.mjs";
import { markUsed } from "../answers.mjs";
import { spentNote } from "../parks.mjs";

const RECORDS = ["lib", "parked-record.mjs"];
const { parkedRecords, renderParkedRecord } = await importDodGuard(...RECORDS);

// The login the workflow writes as, which every comment posted here carries.
export const LOGIN = "pbi-bot";

export const parksOn = (hub) => parkedRecords(hub.comments);

export function post(hub, body) {
  hub.comments.push({ id: hub.next, body, login: LOGIN, author_association: "OWNER" });
  hub.next += 1;
}

// GitHub answers 404 for a comment that is not there.
function remove(hub, id) {
  const at = hub.comments.findIndex((comment) => comment.id === id);
  if (at === -1) {
    throw new Error(`gh api failed: HTTP 404, no comment ${id}`);
  }
  hub.comments.splice(at, 1);
}

// A park already on the issue stays, as parkIssue keeps it.
function park(hub, { action, blocked, unblocksWhen }) {
  if (action === "park" && parksOn(hub).length === 0) {
    post(hub, renderParkedRecord({ blocked, unblocksWhen }));
  }
  if (action === "unpark") {
    parksOn(hub).forEach(({ commentId }) => remove(hub, commentId));
  }
  return { ok: true, problem: null, parked: parksOn(hub) };
}

// gh as ask.mjs calls it on the issue: the workflow's login, the comment
// list as issueComments reads it, a comment posted, and one comment read or
// edited by id.
function gh(hub, args) {
  if (args[1] === "user") {
    return `${LOGIN}\n`;
  }
  const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
  if (args.includes("POST") && path.endsWith("/comments")) {
    post(hub, args.at(-1).slice("body=".length));
    return "{}";
  }
  if (path.endsWith("/comments?per_page=100")) {
    return hub.comments.map((comment) => JSON.stringify(comment)).join("\n");
  }
  const id = Number(/\/issues\/comments\/(\d+)$/u.exec(path)?.[1]);
  const comment = hub.comments.find((candidate) => candidate.id === id);
  if (!comment) {
    throw new Error(`gh api failed: HTTP 404, no comment ${id}`);
  }
  if (args.includes("PATCH")) {
    comment.body = args.at(-1).slice("body=".length);
  }
  return JSON.stringify(comment);
}

export function fakeIssue() {
  const hub = { comments: [], asked: [], next: 100 };
  hub.gh = (args) => gh(hub, args);
  hub.deps = {
    comments: () => [...hub.comments],
    park: (args) => park(hub, args),
    note: (repository, issue, body) => post(hub, body),
    drop: (repository, id) => remove(hub, id),
    spend: (repository, id) => markUsed(repository, id, spentNote, hub.gh),
    put: (question) => hub.asked.push(question),
    answer: () => null,
    isOpen: () => true,
    now: () => 0,
  };
  return hub;
}
