// What pbi-follow-up-queue writes on GitHub: the two records it leaves on a
// follow-up issue, and the question it puts to the owner. A record is a
// comment that starts with its heading, a blank line and its marker, the
// shape dod-guard's trustedRecords reads, so a stranger's comment that quotes
// a marker never counts. This module loads nothing from dod-guard.

// The queue closed the follow-up: its command's output showed the result.
export const SHOWN = Object.freeze({ heading: "## Follow-up result shown", marker: "<!-- pbi-follow-up shown -->" });
// The queue asked the owner, because the output showed the result missed or
// no output could show it in time. It never asks about the same issue twice:
// whatever the owner answers, the owner closes the issue or files the fix.
export const ASKED = Object.freeze({
  heading: "## Follow-up result not shown",
  marker: "<!-- pbi-follow-up asked -->",
});

// ASSUMPTION: the owner reads a comment on a phone. The excerpt of the output
// that shows the result is the session's pick, checked to be the output's own
// words (verdicts.mjs), so it is clipped short in the comment and shorter in
// the question, which also becomes the issue's hold comment.
export const EXCERPT_LIMIT = 1500;
const QUESTION_EXCERPT = 600;

export const oneLine = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();

function clipped(text, limit) {
  const line = oneLine(text);
  return line.length <= limit ? line : `${line.slice(0, limit - 3)}...`;
}

// The excerpt a text may quote as the command's output, or "" for none. Only a
// shown or missed verdict carries an excerpt that verdicts.mjs checked against
// the output word for word. A not-yet verdict is never checked, so what it
// carries is the session's own words and no text quotes it as output.
const outputOf = ({ verdict, evidence }) => (verdict === "not-yet" ? "" : String(evidence ?? ""));

// A code fence longer than any run of backticks inside the text.
function fenced(text) {
  const longest = Math.max(2, ...[...String(text).matchAll(/`+/gu)].map(([run]) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${String(text).trim()}\n${fence}`;
}

// The facts both records and the question quote about one follow-up.
function facts({ followUp, ran }) {
  return [
    `Line: ${followUp.line}`,
    "",
    `Command: \`${followUp.command}\`${ran.exit === null ? "" : ` (exit ${ran.exit})`}`,
  ];
}

const where = ({ base }) => (base ? ` at ${base.branch} ${String(base.sha).slice(0, 7)}` : "");

// The comment the queue leaves when it closes the follow-up.
export function shownComment({ followUp, ran, verdict, date, base }) {
  const followed = followUp.follows;
  return [
    SHOWN.heading,
    "",
    SHOWN.marker,
    "",
    `pbi-follow-up-queue ran this follow-up's command on ${date}${where({ base })}, after ${followed} closed. ` +
      "Its output shows the result, so the queue closes this issue.",
    "",
    ...facts({ followUp, ran }),
    "",
    "Output, the part that shows it:",
    "",
    fenced(verdict.evidence),
    "",
    `Why: ${oneLine(verdict.reason)}`,
  ].join("\n");
}

// The comment the queue leaves beside its question. `why` is "missed" when
// the output showed the result missed and "overdue" when no output could show
// it within `days` days.
export function askedComment({ followUp, ran, verdict, why, date, base, days }) {
  const followed = followUp.follows;
  const stops = "so the queue asked the owner and checks no more.";
  const lead =
    why === "missed"
      ? `pbi-follow-up-queue ran this follow-up's command on ${date}${where({ base })}, after ${followed} closed. ` +
        `Its output shows the result missed, ${stops}`
      : `${days} days have passed since ${followed} closed, and no run of this follow-up's command has printed ` +
        `output that can show the result, ${stops}`;
  const shown = outputOf(verdict);
  const excerpt = shown ? ["", "Output, the part that matters:", "", fenced(shown)] : [];
  const reason = `Why: ${oneLine(verdict.reason)}`;
  const record = [ASKED.heading, "", ASKED.marker, "", lead, "", ...facts({ followUp, ran })];
  return [...record, ...excerpt, "", reason].join("\n");
}

// The question the owner sees in Archon's attention queue, and the park's
// first line on the issue. It quotes the follow-up's line and the output.
export function question({ issue, followUp, verdict, why, days }) {
  const followed = followUp.follows;
  const head =
    why === "missed"
      ? `Follow-up #${issue} did not get its result after ${followed} closed. The command's output shows it missed.`
      : `Follow-up #${issue} has waited ${days} days since ${followed} closed, and no run of its command has ` +
        "printed output that can show its result.";
  const shown = outputOf(verdict);
  const output = shown ? ` The output said: "${clipped(shown, QUESTION_EXCERPT)}"` : "";
  const ending = "Should the fix be revisited, or should this follow-up be closed?";
  const line = `Its line reads: ${clipped(followUp.line, 400)}`;
  return `${head} ${line}${output} Why: ${clipped(verdict.reason, 300)} ${ending}`;
}
