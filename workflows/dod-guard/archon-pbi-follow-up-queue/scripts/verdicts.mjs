// The checks on the judging session's verdicts, before apply writes anything.
// The session reads each follow-up's line and the output of its command and
// says, for each follow-up, one of:
//
// - shown: the output shows the result the line states;
// - missed: the output covers what the line asks about and shows the result
//   did not come (E5);
// - not-yet: the output cannot show it either way, such as a quiet evening
//   when the line asks about a busy one (E4).
//
// `shown` and `missed` close an issue or ask the owner, so each carries an
// excerpt: one literal fragment, or several in source order joined by
// standalone [...] lines. Invented evidence closes nothing.
import { EXCERPT_LIMIT, oneLine } from "./texts.mjs";

export const VERDICTS = Object.freeze(["shown", "missed", "not-yet"]);

// Whitespace in the output (line breaks and indentation of a printed
// report) never decides whether an excerpt is the output's own.
const squeezed = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();

const WORD_END = /[\p{L}\p{M}\p{N}_]$/u;
const WORD_START = /^[\p{L}\p{M}\p{N}_]/u;

// A substring that cuts a token can change its meaning (12 into 1, for
// example). Check both edges, including signs and decimal/group separators.
function escapedSpace(text, at) {
  if (!/[nrt]/u.test(text[at - 1] ?? "")) return false;
  let start = at - 2;
  while (start >= 0 && text[start] === "\\") start -= 1;
  return (at - 2 - start) % 2 === 1;
}

function jsonOutput(output) {
  try { JSON.parse(output); return true; } catch { return false; }
}

function cutsToken(text, at, json) {
  if (json && escapedSpace(text, at)) return false;
  const before = text.slice(Math.max(0, at - 4), at);
  const after = text.slice(at, at + 4);
  return (WORD_END.test(before) && WORD_START.test(after))
    || (/\p{N}$/u.test(before) && /^[.,]\p{N}/u.test(after))
    || (/(?:\p{N}[.,]|[-+−])$/u.test(before) && /^\p{N}/u.test(after));
}

function fragmentEnd(text, fragment, { offset, json }) {
  for (let start = text.indexOf(fragment, offset); start >= 0; start = text.indexOf(fragment, start + 1)) {
    const end = start + fragment.length;
    if (!cutsToken(text, start, json) && !cutsToken(text, end, json)) return end;
  }
  return -1;
}

// An explicit omission joins distant literal excerpts without allowing them
// to appear out of order or be quoted again from the same position.
function quotesOutput(output, evidence) {
  const full = squeezed(output);
  const json = jsonOutput(output);
  if (fragmentEnd(full, squeezed(evidence), { offset: 0, json }) >= 0) return true;
  const fragments = evidence.split(/\r?\n[ \t]*\[\.\.\.\][ \t]*\r?\n/u).map(squeezed);
  let end = 0;
  return fragments.length > 1 && fragments.every((fragment) => {
    if (!fragment) return false;
    end = fragmentEnd(full, fragment, { offset: end, json });
    return end >= 0;
  });
}

// Whether the command printed something a verdict of shown or missed can rest
// on: it ran to its end, so a run Windows killed at its time limit never does.
export const printed = (ran, output) => ran.timedOut !== true && ran.error === "" && squeezed(output) !== "";

// The problems with the session's verdicts, one sentence each, or none.
// `queue` is queue.json, `ran` the executed commands by issue number, and
// `outputs` each command's output by issue number.
export function checkVerdicts(queue, { ran, outputs }, verdicts) {
  const problems = [];
  if (!Array.isArray(verdicts)) {
    return ["verdicts.json has no verdicts list"];
  }
  const due = new Set(queue.followUps.map(({ issue }) => issue));
  const seen = new Set();
  for (const entry of verdicts) {
    const issue = entry?.issue;
    if (!due.has(issue)) {
      problems.push(`a verdict names #${issue}, which this run did not check`);
      continue;
    }
    if (seen.has(issue)) {
      problems.push(`#${issue} has two verdicts`);
      continue;
    }
    seen.add(issue);
    problems.push(...entryProblems(entry, { ran: ran.get(issue), output: outputs.get(issue) ?? "" }));
  }
  for (const issue of due) {
    if (!seen.has(issue)) {
      problems.push(`#${issue} has no verdict`);
    }
  }
  return problems;
}

function entryProblems({ issue, verdict, evidence, reason }, { ran, output }) {
  if (!VERDICTS.includes(verdict)) {
    return [`#${issue}'s verdict is "${verdict}", not one of ${VERDICTS.join(", ")}`];
  }
  const problems = [];
  if (oneLine(reason) === "") {
    problems.push(`#${issue} has no reason`);
  }
  if (verdict === "not-yet") {
    return problems;
  }
  if (!printed(ran, output)) {
    const why = ran.timedOut ? "it timed out" : ran.error || "empty output";
    problems.push(`#${issue}'s command printed no output that can show a result (${why}), so its verdict is not-yet`);
    return problems;
  }
  const excerpt = String(evidence ?? "");
  if (squeezed(excerpt) === "") {
    problems.push(`#${issue}'s ${verdict} verdict quotes no output`);
  } else if (excerpt.length > EXCERPT_LIMIT) {
    const size = `${excerpt.length} characters, over ${EXCERPT_LIMIT}`;
    problems.push(`#${issue}'s excerpt is ${size}; quote only the lines that show it`);
  } else if (!quotesOutput(output, excerpt)) {
    problems.push(`#${issue}'s excerpt is not in its command's output word for word`);
  }
  return problems;
}
