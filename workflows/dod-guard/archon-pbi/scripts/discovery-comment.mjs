import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { LIMITS, oneLine, clip, jsonOf } from "./discovery-records.mjs";

const { isRecordComment, recordPrefix } = await importDodGuard("lib", "comment-record.mjs");

const KIND = Object.freeze({ heading: "## Discoveries", marker: "<!-- pbi-discoveries -->" });
// The parked record's rule (dod-guard lib/parked-record.mjs): only a comment by
// someone with write-level standing on the repository is a record, so a
// stranger's comment never puts text in front of the deciding session.
export const TRUSTED_AUTHORS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// The JSON is written on one line, and a JSON string never holds a raw line
// break, so the first line that is exactly three backticks closes the block.
const JSON_BLOCK = /^```json\n([\s\S]*?)\n```$/mu;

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

