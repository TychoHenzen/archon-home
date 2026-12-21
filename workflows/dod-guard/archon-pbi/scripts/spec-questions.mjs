// The questions a spec leaves for the owner: their shape on the issue body,
// what breaks that shape, and the question a park carries.

import { sectionOf } from "./spec-body.mjs";

// The question pbi-ask turns into one choice per question in the body.
// reask.mjs asks a lost question again from the park's own text, so the kind
// of question has to be readable from the text alone.
export const SPEC_QUESTIONS = "Spec questions for #";

// The questions refine-spec leaves for the owner, one `### Q<n>: <question>`
// heading each, with an explanation, its options and its recommendation
// under it:
//
//   ### Q1: Can a player switch ironman off partway through a run?
//
//   Ironman is the mode where the game saves over the same slot after every
//   day, so a player cannot reload an earlier day when a run goes badly. ...
//
//   - `locked` Locked for the run: the player picks ironman on the new-game screen, and it stays on until the run ends.
//   - `toggle` Can switch off: the pause menu can turn ironman off, which ends ironman for that run for good.
//
//   Recommended: `locked` (high confidence), because a player who could switch it off would do so just to be rescued.
//
// The owner sees each question alone, often on a phone and weeks after they
// last thought about the issue. Until 2026-12-12 a question was one sentence
// of at most 200 characters with nothing under it but the options, and the
// owner called archon-home #126's question illegible, because it never said
// what the issue was about or what the choice changed for them. So the
// explanation is required, and the limits are wide enough for whole
// sentences. ASSUMPTION: four questions a round. Write-off #63, a whole
// milestone, had four choices that changed what a player sees, and more taps
// than that make a form.
//
// The confidence is optional, because a question with a fault costs a whole
// refine pass and a missing confidence only leaves the owner's screen without
// one. Archon shows it beside the recommended option.
export const QUESTIONS_HEADING = "## Questions for the owner";

// ASSUMPTION: an explanation under 150 characters cannot say both what the
// issue is for and what the choice changes, and one over 1,500 is the spec
// again. A label is a button, so it stays short.
export const LIMITS = Object.freeze({
  questions: 4,
  options: [2, 3],
  question: 300,
  about: [150, 1500],
  label: 40,
  does: 300,
  why: 300,
});

const QUESTION = /^### (Q\d+):[ \t]*(.*?)[ \t]*$/gmu;
const OPTION = /^- `([^`]*)` ([^:]+): (.+)$/u;
const RECOMMENDED = /^Recommended: `([^`]*)`(?: \(([^)]*) confidence\))?, (.+)$/u;

// Archon's confidence levels for a recommendation.
const CONFIDENCE = new Set(["low", "medium", "high"]);

// Archon's own rule for an option id.
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

// Archon adds an `other` option, with a box for the owner's own words, to
// every question pbi-ask asks, so no question may declare one.
const OTHER = "other";
export const questionsOf = (body) => sectionOf(body, QUESTIONS_HEADING);
const shortLine = (text) => (text.length > 80 ? `${text.slice(0, 80)}...` : text);

const tooLong = (what, text, limit) =>
  text.length > limit ? [`${what} runs to ${text.length} characters, over the limit of ${limit}`] : [];

const isListed = (line) => OPTION.test(line.trim()) || RECOMMENDED.test(line.trim());

// The explanation is everything between the heading and the first option,
// with each paragraph on one line, because the owner reads it as plain text
// and a wrapped line would break in the middle of a sentence there.
function aboutOf(lines) {
  return lines
    .join("\n")
    .split(/\n[ \t]*\n/u)
    .map((paragraph) => paragraph.split("\n").map((each) => each.trim()).filter(Boolean).join(" "))
    .filter(Boolean)
    .join("\n\n");
}

function aboutProblems(id, about) {
  const [fewest, most] = LIMITS.about;
  const problems = [];
  if (about === "") {
    problems.push(
      `${id} has no explanation between its heading and its options: say what the issue is for and what the choice changes for the owner`,
    );
  } else if (about.length < fewest) {
    problems.push(
      `${id}'s explanation runs to ${about.length} characters, and it needs at least ${fewest} to say what the issue is for and what the choice changes for the owner`,
    );
  }
  return [...problems, ...tooLong(`${id}'s explanation`, about, most)];
}

function recommendationOf([, option, confidence, why]) {
  return { option, why: why.trim(), ...(confidence === undefined ? {} : { confidence }) };
}

// One line under the explanation: an option, the recommendation, or a fault.
function readLine(id, line, read) {
  const option = OPTION.exec(line);
  if (option) {
    read.options.push({ id: option[1], label: option[2].trim(), does: option[3].trim() });
    return;
  }
  const recommended = RECOMMENDED.exec(line);
  if (recommended) {
    read.recommendation = recommendationOf(recommended);
    return;
  }
  read.problems.push(`${id} has a line that is neither an option nor its recommendation: "${shortLine(line)}"`);
}

// A question's block, read line by line: its explanation, then its options and
// its recommendation.
function readBlock(id, block) {
  const lines = block.split(/\r?\n/u);
  const listFrom = lines.findIndex(isListed);
  const about = aboutOf(listFrom === -1 ? lines : lines.slice(0, listFrom));
  const read = { about, options: [], recommendation: null, problems: aboutProblems(id, about) };
  const listed = listFrom === -1 ? [] : lines.slice(listFrom);
  for (const line of listed.map((each) => each.trim()).filter(Boolean)) {
    readLine(id, line, read);
  }
  return read;
}

function textProblems(id, text) {
  const ending = text.endsWith("?") ? [] : [`${id} does not end with a question mark: "${shortLine(text)}"`];
  return [...ending, ...tooLong(`${id}'s question`, text, LIMITS.question)];
}

function countProblems(id, options) {
  const [fewest, most] = LIMITS.options;
  return options.length < fewest || options.length > most
    ? [`${id} offers ${options.length} options, and a question offers ${fewest} or ${most}`]
    : [];
}

// `ids` holds the option ids read so far, and gains this one.
function optionProblems(id, option, ids) {
  const problems = [];
  if (!KEBAB.test(option.id) || option.id === OTHER) {
    const shape = `must be lowercase words joined by hyphens, and never \`${OTHER}\``;
    problems.push(`${id}'s option id \`${option.id}\` ${shape}`);
  }
  if (ids.has(option.id)) {
    problems.push(`${id} offers \`${option.id}\` twice`);
  }
  ids.add(option.id);
  return [
    ...problems,
    ...tooLong(`${id}'s option label "${shortLine(option.label)}"`, option.label, LIMITS.label),
    ...tooLong(`${id}'s option \`${option.id}\``, option.does, LIMITS.does),
  ];
}

function recommendationProblems(id, recommendation, ids) {
  if (recommendation === null) {
    return [`${id} has no "Recommended: \`<option>\`, <why>" line`];
  }
  const { option, confidence, why } = recommendation;
  const problems = [];
  if (!ids.has(option)) {
    problems.push(`${id} recommends \`${option}\`, which is not one of its options`);
  }
  if (confidence !== undefined && !CONFIDENCE.has(confidence)) {
    problems.push(`${id}'s confidence "${confidence}" must be low, medium or high`);
  }
  return [...problems, ...tooLong(`${id}'s recommendation`, why, LIMITS.why)];
}

// One question's block, and every way it breaks the shape above, so
// refine-spec learns all of them from one stop.
function questionFrom(id, text, block) {
  const { about, options, recommendation, problems: inBlock } = readBlock(id, block);
  const head = [...inBlock, ...textProblems(id, text), ...countProblems(id, options)];
  const ids = new Set();
  const inOptions = options.flatMap((option) => optionProblems(id, option, ids));
  const problems = [...head, ...inOptions, ...recommendationProblems(id, recommendation, ids)];
  return { question: { id, text, about, options, recommendation }, problems };
}

// The open questions, and every way they break the shape above. A body with
// no `## Questions for the owner` section has none.
export function questionsFrom(body) {
  const section = questionsOf(body);
  if (section === "") {
    return { questions: [], problems: [] };
  }
  const heads = [...section.matchAll(QUESTION)];
  const problems = [];
  if (heads.length === 0) {
    problems.push(`${QUESTIONS_HEADING} holds no \`### Q1: <question>\` heading, and the section is left out when nothing is open`);
  }
  if (heads.length > LIMITS.questions) {
    problems.push(`${QUESTIONS_HEADING} holds ${heads.length} questions, and one round asks at most ${LIMITS.questions}`);
  }
  const endOf = (index) => heads[index + 1]?.index ?? section.length;
  const blockOf = (head, index) => section.slice(head.index + head[0].length, endOf(index));
  const read = heads.map((head, index) => questionFrom(head[1], head[2], blockOf(head, index)));
  const questions = read.map(({ question }) => question);
  problems.push(...read.flatMap((each) => each.problems));
  if (new Set(questions.map(({ id }) => id)).size !== questions.length) {
    problems.push(`${QUESTIONS_HEADING} names a question twice`);
  }
  return { questions, problems };
}

// The question the park and pbi-ask carry. It reads the same in Archon and,
// when Archon will not take it, on the issue itself.
export function specQuestion(number, count) {
  const many = count === 1 ? "1 question" : `${count} questions`;
  return `${SPEC_QUESTIONS}${number}: ${many} under "Questions for the owner" in the issue body, each a choice between two or three options.`;
}

export const isSpecQuestion = (text) => String(text ?? "").startsWith(SPEC_QUESTIONS);
