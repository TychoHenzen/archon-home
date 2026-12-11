// The contrast step: check the comparison session's contrast.json against the
// pair, then write the report. Rows follow harness2's record format, one per
// component. A comparison with any bad row or lesson is rejected whole, and
// the error names each problem. A lesson whose cited rows are all confounded
// is not written, and the report says why. The lesson stays in the report:
// the maintainer makes any change by hand.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "./common.mjs";
import { citeProblem } from "./findings.mjs";
import { renderContrast } from "./contrast-report.mjs";

export const VERDICTS = ["helped", "hurt", "no observed effect", "confounded"];
// ASSUMPTION: a lesson's confidence is one of three words a reader can weigh
// at a glance; the request names a confidence but no scale.
export const CONFIDENCES = ["low", "medium", "high"];
const ID = /^[a-z0-9][a-z0-9-]*$/;
const ROW_TEXT = [
  ["changed", "what changed between the two runs"],
  ["observed", "what difference was observed"],
];
const LESSON_PARTS = [
  ["cue", "a cue, the kind of situation it applies to"],
  ["change", "the change to make"],
  ["component", "the component the change concerns"],
  ["evidence", "evidence citing the rows behind it"],
  ["confidence", "a confidence"],
];

const text = (value) => (typeof value === "string" ? value.trim() : "");
const listOf = (value) => (Array.isArray(value) ? value : []);

function rowProblems(row, label, components, runs) {
  const problems = [];
  const component = text(row.component).toLowerCase();
  if (component === "") {
    problems.push(`${label} names no component`);
  } else if (components.has(component)) {
    problems.push(
      `${label} is a second row for component "${text(row.component)}"; a comparison writes one row per component`,
    );
  }
  components.add(component);
  for (const [field, meaning] of ROW_TEXT) {
    if (text(row[field]) === "") {
      problems.push(`${label} does not say ${meaning}`);
    }
  }
  const cite = citeProblem(row.where, runs, label);
  if (cite) {
    problems.push(cite);
  }
  if (!VERDICTS.includes(row.verdict)) {
    problems.push(
      `${label} has verdict ${JSON.stringify(row.verdict ?? null)}, which is not one of: ${VERDICTS.join(", ")}`,
    );
  }
  return problems;
}

function rowsProblems(rows, runs) {
  const ids = new Set();
  const components = new Set();
  return rows.flatMap((row, i) => {
    const id = String(row?.id ?? "");
    const label = `row ${id || i + 1}${text(row?.component) ? ` (${text(row.component)})` : ""}`;
    const problems = [];
    if (!ID.test(id) || ids.has(id)) {
      problems.push(`${label} has a missing, malformed or repeated id`);
    }
    ids.add(id);
    return [...problems, ...rowProblems(row ?? {}, label, components, runs)];
  });
}

function lessonProblems(lesson, rows) {
  const problems = [];
  for (const [part, meaning] of LESSON_PARTS) {
    const value = lesson[part];
    if (Array.isArray(value) ? value.length === 0 : text(value) === "") {
      problems.push(`the lesson has no ${part}: ${meaning}`);
    }
  }
  const ids = new Set(rows.map((row) => row?.id));
  for (const id of listOf(lesson.evidence)) {
    if (!ids.has(id)) {
      problems.push(`the lesson's evidence cites row ${JSON.stringify(id)}, which the comparison does not have`);
    }
  }
  if (lesson.evidence !== undefined && !Array.isArray(lesson.evidence)) {
    problems.push("the lesson's evidence is not a list of row ids");
  }
  if (text(lesson.confidence) !== "" && !CONFIDENCES.includes(lesson.confidence)) {
    problems.push(
      `the lesson's confidence ${JSON.stringify(lesson.confidence)} is not one of: ${CONFIDENCES.join(", ")}`,
    );
  }
  return problems;
}

function lessonsProblems(lessons, rows) {
  if (lessons.length > 1) {
    return [`the comparison wrote ${lessons.length} lessons; a comparison writes at most one lesson`];
  }
  return lessons.flatMap((lesson) => lessonProblems(lesson ?? {}, rows));
}

// The lesson to write, or why none is written.
function lessonOf(lessons, rows) {
  const [lesson] = lessons;
  if (!lesson) {
    return { lesson: null, reason: "The comparison proposed no lesson." };
  }
  const cited = rows.filter((row) => lesson.evidence.includes(row.id));
  if (cited.every((row) => row.verdict === "confounded")) {
    const named = cited.map((row) => `${row.id} (${text(row.component)})`).join(", ");
    return {
      lesson: null,
      reason:
        `No lesson was written, because every row behind it is confounded: ${named}. ` +
        "One pair of runs cannot isolate the cause of a confounded difference.",
    };
  }
  return { lesson, reason: "" };
}

export function contrast({ dir }) {
  const { stage, runs } = readJson(join(dir, "pair.json"));
  const raw = readJson(join(dir, "contrast.json"));
  const rows = listOf(raw.rows);
  const lessons = raw.lessons === undefined ? [] : listOf(raw.lessons);
  const problems = [
    ...(Array.isArray(raw.rows) ? [] : ["the comparison has no rows list"]),
    ...(raw.lessons === undefined || Array.isArray(raw.lessons) ? [] : ["the comparison's lessons is not a list"]),
    ...rowsProblems(rows, runs),
    ...lessonsProblems(lessons, rows),
  ];
  if (problems.length > 0) {
    throw new Error(`the comparison is rejected:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
  }
  const report = renderContrast({ stage, runs, rows, ...lessonOf(lessons, rows) });
  writeFileSync(join(dir, "contrast.md"), report);
  return report;
}
