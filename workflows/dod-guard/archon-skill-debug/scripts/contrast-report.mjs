// The contrastive mode's report: the two runs as archon.db recorded them, one
// table row per component, and the lesson or why none was written. It goes to
// the run's artifacts and output only; nothing here edits a file or opens a
// pull request.
const NOT_RECORDED = "not recorded";

// A table cell holds one line, and a pipe would end it early.
const cell = (value) =>
  String(value ?? "")
    .replace(/\s*\r?\n\s*/g, " ")
    .replace(/\|/g, "\\|")
    .trim();

const shown = (value) => (value === null || value === undefined || value === "" ? NOT_RECORDED : value);

function cost(value) {
  return typeof value === "number" ? `$${value.toFixed(4)}` : NOT_RECORDED;
}

// Every token count under the name archon.db gives it.
function tokens(value) {
  if (!value || typeof value !== "object") {
    return NOT_RECORDED;
  }
  return Object.entries(value)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ");
}

function when(timestamp) {
  return timestamp ? String(timestamp).replace("T", " ").slice(0, 16) : NOT_RECORDED;
}

function runRow(run) {
  const issue = run.kind === "rework" ? `#${run.issue}, ran again ${when(run.ranAgainAt)}` : `#${run.issue}`;
  return [
    run.k,
    run.kind,
    issue,
    `${run.workflow} ${String(run.runId).slice(0, 8)}`,
    when(run.startedAt ?? run.completedAt),
    shown(run.model),
    cost(run.costUsd),
    tokens(run.tokens),
    shown(run.turns),
    shown(run.outcome),
    run.steps,
  ];
}

function table(header, rows) {
  const line = (cells) => `| ${cells.map(cell).join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)];
}

function runsSection(runs) {
  const header = [
    "Run",
    "Kind",
    "Issue",
    "Workflow run",
    "Started",
    "Model",
    "Cost",
    "Tokens",
    "Turns",
    "Outcome",
    "Steps",
  ];
  const repositories = [...new Set(runs.map((run) => run.repository).filter(Boolean))];
  return [
    `Both runs come from archon.db${repositories.length ? `, in ${repositories.join(" and ")}` : ""}. ` +
      "No run of the stage was started for this comparison.",
    "",
    ...table(header, runs.map(runRow)),
  ];
}

function rowsSection(rows) {
  if (rows.length === 0) {
    return ["The comparison found no component that differed between the two runs."];
  }
  const header = ["Row", "Component", "What changed", "What was observed", "Where", "Verdict"];
  return table(
    header,
    rows.map((row) => [row.id, row.component, row.changed, row.observed, row.where, row.verdict]),
  );
}

function lessonSection(lesson, reason) {
  if (!lesson) {
    return [reason];
  }
  return [
    `- Cue: ${cell(lesson.cue)}`,
    `- Change (${cell(lesson.component)}): ${cell(lesson.change)}`,
    `- Evidence: ${lesson.evidence.length === 1 ? "row" : "rows"} ${lesson.evidence.map(cell).join(", ")}`,
    `- Confidence: ${cell(lesson.confidence)}`,
  ];
}

export function renderContrast({ stage, runs, rows, lesson, reason }) {
  const out = [
    `## Skill debug, contrast: ${stage}`,
    "",
    ...runsSection(runs),
    "",
    "### What differed",
    "",
    ...rowsSection(rows),
    "",
    "### Lesson",
    "",
    ...lessonSection(lesson, reason),
  ];
  return `${out.join("\n")}\n`;
}
