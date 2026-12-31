// The discoveries record: one issue comment per pbi queue run on the root it
// held, listing what its stages found outside that PBI. close writes it from
// the record files the stages left, and pbi-discovery-queue reads it, decides
// each record, and writes each decision back into the same comment. The
// comment is the only store, so the pbi line keeps no state off GitHub.
//
// Every GitHub call goes through `run(command, args)`, which returns
// { status, stdout, stderr }, so the tests drive it offline.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ghJson, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { retryingGhReads } from "../../archon-shared/scripts/gh-read.mjs";

const { isRecordComment, recordPrefix } = await importDodGuard("lib", "comment-record.mjs");

export const LABEL = "pbi-discoveries";
// The line an issue pbi-discovery-queue filed carries for each record it came
// from, so a pass that stopped half way finds the issue again. refine and
// refine-spec keep these lines, and the build queue reads them to take the
// owner's issues before discovery's (route-next.mjs). The trailing space keeps
// the discoveries comment's own marker, `<!-- pbi-discoveries -->`, out.
const FILED = "<!-- pbi-discovery ";
export const refMarker = (ref) => `${FILED}${ref} -->`;
export const discoveryFiled = (body) => String(body ?? "").includes(FILED);
// The refs of the marker lines a body carries, in order.
export const markedRefs = (body) =>
  [...String(body ?? "").matchAll(/^<!-- pbi-discovery (\d+\/\d+\/\d+) -->[ \t]*$/gmu)].map((found) => found[1]);
const KIND = Object.freeze({ heading: "## Discoveries", marker: "<!-- pbi-discoveries -->" });
// The parked record's rule (dod-guard lib/parked-record.mjs): only a comment by
// someone with write-level standing on the repository is a record, so a
// stranger's comment never puts text in front of the deciding session.
export const TRUSTED_AUTHORS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// ASSUMPTION: the comment states each record twice, as lines a person reads
// and as JSON the queue reads. With its longest decision, which may name
// another repository, a record takes at most about 3250 characters and a
// typical one about 1650, so 6000 holds one worst-case record or three
// typical ones; the rest stay in the run's artifacts and the comment counts
// them. GitHub's own limit is 65,536.
const BODY_LIMIT = 6000;
const LIMITS = { title: 120, places: 3, place: 150, evidence: 600, effect: 200, reason: 200 };
// The JSON is written on one line, and a JSON string never holds a raw line
// break, so the first line that is exactly three backticks closes the block.
const JSON_BLOCK = /^```json\n([\s\S]*?)\n```$/mu;

const oneLine = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();
const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 3)}...` : text);

// The JSON in `text`, or null when it holds none.
function jsonOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const notARecord = (raw, title) => raw === null || typeof raw !== "object" || Array.isArray(raw) || title === "";

const placesOf = (where) =>
  (Array.isArray(where) ? where : [where])
    .map((place) => clip(oneLine(place).replaceAll("`", "'"), LIMITS.place))
    .filter(Boolean)
    .slice(0, LIMITS.places);

// One record file a stage wrote. A file that is not the agreed shape is kept
// as text, so a badly written record still reaches the deciding session.
export function recordOf(name, text) {
  const raw = jsonOf(text);
  const title = clip(oneLine(raw?.title), LIMITS.title);
  if (notARecord(raw, title)) {
    const evidence = clip(String(text).trim(), LIMITS.evidence);
    return { title: `Unreadable discovery record ${name}`, where: [], evidence, effect: "unknown", decision: null };
  }
  const where = placesOf(raw.where);
  return {
    title,
    where,
    evidence: clip(String(raw.evidence ?? "").trim(), LIMITS.evidence),
    effect: clip(oneLine(raw.effect), LIMITS.effect) || "not stated",
    decision: null,
  };
}

export function readRecordFiles(folder) {
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => recordOf(name, readFileSync(join(folder, name), "utf8")));
}

function decisionLine({ decision }) {
  if (decision === null) {
    return "waiting for pbi-discovery-queue";
  }
  // A decision pbi-discovery-queue wrote to another repository, such as a
  // defect of dod-guard's own, names that repository.
  const { outcome, issue, reason, repository = "" } = decision;
  const where = `${repository}#${issue}`;
  return { file: `filed as ${where}`, track: `tracked on ${where}`, drop: `dropped: ${reason}` }[outcome];
}

function itemLines(record, index) {
  const where = record.where.length > 0 ? record.where.map((place) => `\`${place}\``).join(", ") : "not stated";
  return [
    `${index + 1}. **${record.title}**`,
    `   Where: ${where}`,
    `   Effect: ${record.effect}`,
    `   Decision: ${decisionLine(record)}`,
  ];
}

// A decision's reason is the deciding session's prose; the comment keeps one
// short line of it.
function shortDecision(record) {
  const reason = record?.decision?.reason;
  if (typeof reason !== "string") {
    return record;
  }
  return { ...record, decision: { ...record.decision, reason: clip(oneLine(reason), LIMITS.reason) } };
}

// The comment: the record heading and marker, a list a person can read, and
// the records as JSON for pbi-discovery-queue. `data.left` counts records
// that did not fit and stayed in the run's artifacts.
export function renderComment(given) {
  const data = { ...given, records: given.records.map(shortDecision) };
  const left = data.left ?? 0;
  const queue = data.queue ? `pbi-${data.queue}-queue` : "A pbi queue";
  const lines = [
    recordPrefix(KIND),
    "",
    `${queue} run \`${data.run}\` found these while it worked on #${data.issue}. They are outside what #${data.issue} covers.`,
    "pbi-discovery-queue decides each one and writes its decision here.",
    "",
    ...data.records.flatMap(itemLines),
  ];
  if (left > 0) {
    lines.push("", `${left} more did not fit in one comment and stayed in the run's artifacts.`);
  }
  const json = JSON.stringify({ version: 1, ...data });
  lines.push("", "<details><summary>Records for pbi-discovery-queue</summary>", "", "```json", json, "```", "", "</details>");
  return lines.join("\n");
}

const RECORD_FIELDS = ["title", "where", "evidence", "effect", "decision"];

const headerLacks = (data) =>
  data?.version !== 1 || typeof data.run !== "string" || !Number.isInteger(data.issue);

function dataProblem(data) {
  if (headerLacks(data)) {
    return "its records block lacks version 1, run or issue";
  }
  if (!Array.isArray(data.records)) {
    return "its records block has no records list";
  }
  const broken = data.records.findIndex((record) => RECORD_FIELDS.some((field) => !Object.hasOwn(record ?? {}, field)));
  return broken === -1 ? "" : `record ${broken + 1} lacks a field`;
}

// A trusted discoveries comment as { commentId, data, problem }, or null for
// any other comment. A record comment whose block does not parse keeps a
// problem, so the queue reports it instead of skipping it unseen.
export function discoveriesOf(comment) {
  if (!(TRUSTED_AUTHORS.has(comment?.author_association) && isRecordComment(comment, KIND))) {
    return null;
  }
  const data = jsonOf(JSON_BLOCK.exec(String(comment.body).replace(/\r\n/gu, "\n"))?.[1]);
  const problem = data === null ? "its records block is missing or is not JSON" : dataProblem(data);
  return { commentId: comment.id, data: problem ? null : data, problem };
}

export const refOf = (issue, commentId, index) => `${issue}/${commentId}/${index}`;

export function parseRef(ref) {
  const match = /^(\d+)\/(\d+)\/(\d+)$/u.exec(String(ref));
  if (!match) {
    throw new Error(`${ref} is not an <issue>/<comment>/<index> reference`);
  }
  return { issue: Number(match[1]), commentId: Number(match[2]), index: Number(match[3]) };
}

// --- GitHub ---

// A root's comment list or an author's issue list can pass Node's 1 MiB default.
// The scripts hand this one runner to their reads and their writes alike, so
// it asks again only a gh call gh-read.mjs knows as a read, after a failure
// that passes on its own. A write, and any command that is not gh, runs once.
// `maxBuffer` caps a command's output, 64 MiB unless a script reads more.
// `spawn`, `pauses` and `pause` are the tests' seams.
export function processRunner({
  spawn = spawnSync,
  maxBuffer = 64 * 1024 * 1024,
  ...retry
} = {}) {
  const once = (command, args, options = {}) =>
    spawn(command, args, { encoding: "utf8", windowsHide: true, maxBuffer, ...options });
  const retrying = retryingGhReads(once, retry);
  return (command, args, options = {}) =>
    options.timeout === undefined ? retrying(command, args) : once(command, args, options);
}

export const runProcess = processRunner();

export function listComments(run, repository, issue) {
  const endpoint = `repos/${repository}/issues/${issue}/comments?per_page=100`;
  const pages = ghJson(run, ["api", "--paginate", "--slurp", endpoint], `reading #${issue}'s comments`);
  return pages.flat();
}

export function readComment(run, repository, commentId) {
  return ghJson(run, ["api", `repos/${repository}/issues/comments/${commentId}`], `reading comment ${commentId}`);
}

// The body goes in a file, because a long comment passed as an argument
// passes Windows' command-line limit.
function sendBody(run, { method, endpoint, body, scratch, what }) {
  const file = join(scratch, "comment-body.json");
  writeFileSync(file, JSON.stringify({ body }));
  return ghJson(run, ["api", "-X", method, endpoint, "--input", file], what);
}

export function postComment(run, { repository, issue, body, scratch }) {
  const endpoint = `repos/${repository}/issues/${issue}/comments`;
  return sendBody(run, { method: "POST", endpoint, body, scratch, what: `commenting on #${issue}` });
}

export function editComment(run, { repository, commentId, body, scratch }) {
  const endpoint = `repos/${repository}/issues/comments/${commentId}`;
  return sendBody(run, { method: "PATCH", endpoint, body, scratch, what: `editing comment ${commentId}` });
}

function labelCall(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
}

export function markIssue(run, { repository, issue }) {
  const create = ["label", "create", LABEL, "--repo", repository, "--force", "--color", "5319E7"];
  const described = [...create, "--description", "A pbi queue run found something outside this PBI"];
  labelCall(run, described, `creating the ${LABEL} label`);
  labelCall(run, ["issue", "edit", String(issue), "--repo", repository, "--add-label", LABEL], `labelling #${issue}`);
}

export function unmarkIssue(run, { repository, issue }) {
  const args = ["issue", "edit", String(issue), "--repo", repository, "--remove-label", LABEL];
  labelCall(run, args, `removing the ${LABEL} label from #${issue}`);
}

// The fit is measured with every record at its longest decision, so the
// decisions pbi-discovery-queue writes back later keep it under BODY_LIMIT.
// ASSUMPTION: an Archon run id and a commit sha are each at most 64 characters.
// A repository name is at most 140: GitHub allows 39 for the owner and 100
// for the name.
const WIDEST_DECISION = Object.freeze({
  outcome: "drop",
  issue: Number.MAX_SAFE_INTEGER,
  repository: "x".repeat(140),
  reason: '"'.repeat(LIMITS.reason),
  run: "x".repeat(64),
  sha: "0".repeat(64),
});
const widestDecided = (records) => records.map((record) => ({ ...record, decision: WIDEST_DECISION }));

// close's half: the run's records as one comment on the root, and the label
// pbi-discovery-queue looks for. A comment this run already posted is left as
// it is, because the queue may have written decisions into it since.
export function publishDiscoveries(run, { repository, issue, queue, runId, folder, scratch }) {
  const records = readRecordFiles(folder);
  if (records.length === 0) {
    return { discoveries: 0 };
  }
  const posted = listComments(run, repository, issue)
    .map(discoveriesOf)
    .some((found) => found?.data?.run === runId);
  if (!posted) {
    const rendered = (kept, decided) =>
      renderComment({ run: runId, queue, issue, records: decided(kept), left: records.length - kept.length });
    let kept = records;
    while (rendered(kept, widestDecided).length > BODY_LIMIT && kept.length > 1) {
      kept = kept.slice(0, -1);
    }
    postComment(run, { repository, issue, body: rendered(kept, (given) => given), scratch });
  }
  markIssue(run, { repository, issue });
  return { discoveries: records.length };
}
