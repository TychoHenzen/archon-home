// The spec path (a queue's `flow` input set to "spec"; owner, 2026-12-01).
// Refinement settles design decisions only: it writes what a player or user
// can observe, each line with the source it comes from and why it matters,
// and leaves files, code and tasks to implementation. A spec body therefore
// has none of the records dod-guard's step plans keep under
// `## Implementation notes`, and the classifier reads it as needing
// refinement. This module says when such a body is ready for build anyway,
// and which build takes it.
//
// The owner's part is answering questions, not approving text (owner,
// 2026-12-05: "i will not read a wall of text"). Until then each feature
// waited for the owner to approve its whole `## Examples` section, often
// 5,000 characters, while the choices that shaped it sat under
// `## Design decisions`, made by the session itself. Now refine-spec asks
// the owner each design choice that changes what a player or user sees and
// that no source settles, as a question with an explanation and two or
// three options, under `## Questions for the owner`. pbi-ask puts each one
// to the owner as a one-tap choice, and the next refine-spec pass writes the answers in. A
// spec with no open question goes to Todo with nobody asked. A feature, a
// design change or a bug is built test first (tdd.mjs) where the repository
// has a test-first profile, and by the plain build elsewhere.
//
// A chore changes nothing a player or user observes, so it has no examples
// and rarely a question for the owner, and it never takes the test-first build: the
// test-first build finishes an example only once a new test has failed on it
// and then passed, and no test of a chore can fail first. Write-off #30's
// build spent 37 turns on a chore's frame-time example and left the frame
// slower. A chore takes its own path (owner, 2026-12-03): refine-spec writes
// its acceptance criteria, and the plain build delivers it.
//
// A root that already carries dod-guard's structured records or comments
// (step plans, a handoff) stays on the plan path to the end, whatever the
// queue's flow: submit-draft-pr and complete-pr read those comments too and
// treat the ticket as structured.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { acceptanceCriteria } = await importDodGuard("lib", "acceptance-criteria.mjs");
const { parseIssueBodyRecords } = await importDodGuard("lib", "issue-body-records.mjs");

export const FLOWS = new Set(["plan", "spec"]);
export const BUILDS = new Set(["plan", "tdd", "plain"]);
export const KINDS = new Set(["feature", "design", "bug", "chore"]);
const SPEC = /<!-- archon:spec kind=([a-z]+) -->/u;
const EXAMPLE = /^### (E\d+):[ \t]*(.*?)[ \t]*$/gmu;

// The question pbi-ask turns into one choice per question in the body.
// reask.mjs asks a lost question again from the park's own text, so the kind
// of question has to be readable from the text alone.
export const SPEC_QUESTIONS = "Spec questions for #";

// An empty value is an unset input, so it takes the input's default.
export function flowOf(value) {
  const flow = String(value ?? "").trim() || "plan";
  if (!FLOWS.has(flow)) {
    throw new Error(`flow must be plan or spec, not ${flow}`);
  }
  return flow;
}

// The kind the spec's marker states, or null for a body that is no spec.
export function specKind(body) {
  return SPEC.exec(String(body ?? ""))?.[1] ?? null;
}

export const CHORE = "chore";

// The build a root takes. `structured` is whether dod-guard's
// structuredMarkers finds step-plan records or comments on the issue, and
// `profiled` whether the repository has a test-first profile (tdd.mjs). A
// body with no spec marker and no records has not been refined yet; it is
// given "plan", which no build stage reaches before refinement.
export function buildOf({ body, structured, profiled, comments = [] }) {
  const kind = specKind(body);
  if (structured || kind === null) {
    return "plan";
  }
  return kind !== CHORE && profiled && !renderHeld(comments) ? "tdd" : "plain";
}

// The flow one root's refinement takes in a queue whose own flow is `flow`.
// A structured root keeps refine-backlog-item, which can correct the step
// plans it is built from; a spec root, chore or not, refines with refine-spec.
export function rootFlow(flow, structured) {
  return structured ? "plan" : flowOf(flow);
}

// The section under `heading`, from that heading to the next `## ` heading,
// or "" when the body has none.
function sectionOf(body, heading) {
  const text = String(body ?? "").replace(/\r\n/gu, "\n");
  const start = text.search(new RegExp(`^${heading}[ \\t]*$`, "mu"));
  if (start < 0) {
    return "";
  }
  const rest = text.slice(start);
  const next = rest.slice(1).search(/^## /mu);
  return (next < 0 ? rest : rest.slice(0, next + 1)).trim();
}

export const examplesOf = (body) => sectionOf(body, "## Examples");

// The text of every checkbox under `## Acceptance criteria`, checked or not.
// A build delivers these, and dod-guard's ordinary path proves each one in
// the draft pull request's body, so they are read with complete-pr's parser.
export const criteriaOf = (body) => acceptanceCriteria(body).map(({ text }) => text);

// The spec's examples, each with its id, its name and the text under its
// `### E<n>: <name>` heading.
export function examplesFrom(body) {
  const section = examplesOf(body);
  const heads = [...section.matchAll(EXAMPLE)];
  const examples = heads.map((head, index) => ({
    id: head[1],
    name: head[2],
    text: section.slice(head.index, heads[index + 1]?.index ?? section.length).trim(),
  }));
  const ids = new Set(examples.map(({ id }) => id));
  if (ids.size !== examples.length) {
    throw new Error("the spec names an example twice");
  }
  return examples;
}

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

function overLimit(problems, what, text, limit) {
  if (text.length > limit) {
    problems.push(`${what} runs to ${text.length} characters, over the limit of ${limit}`);
  }
}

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

function aboutProblems(id, about, problems) {
  const [fewest, most] = LIMITS.about;
  if (about === "") {
    problems.push(
      `${id} has no explanation between its heading and its options: say what the issue is for and what the choice changes for the owner`,
    );
  } else if (about.length < fewest) {
    problems.push(
      `${id}'s explanation runs to ${about.length} characters, and it needs at least ${fewest} to say what the issue is for and what the choice changes for the owner`,
    );
  }
  overLimit(problems, `${id}'s explanation`, about, most);
}

// One question's block: its explanation, then its options and its
// recommendation, read line by line. Every fault goes on `problems`, so
// refine-spec learns all of them from one stop.
function questionFrom(id, text, block, problems) {
  const options = [];
  let recommendation = null;
  const lines = block.split(/\r?\n/u);
  const listFrom = lines.findIndex(isListed);
  const about = aboutOf(listFrom === -1 ? lines : lines.slice(0, listFrom));
  aboutProblems(id, about, problems);
  const listed = listFrom === -1 ? [] : lines.slice(listFrom);
  for (const line of listed.map((each) => each.trim()).filter(Boolean)) {
    const option = OPTION.exec(line);
    const recommended = RECOMMENDED.exec(line);
    if (option) {
      options.push({ id: option[1], label: option[2].trim(), does: option[3].trim() });
    } else if (recommended) {
      const [, option, confidence, why] = recommended;
      recommendation = { option, why: why.trim(), ...(confidence === undefined ? {} : { confidence }) };
    } else {
      problems.push(`${id} has a line that is neither an option nor its recommendation: "${shortLine(line)}"`);
    }
  }
  if (!text.endsWith("?")) {
    problems.push(`${id} does not end with a question mark: "${shortLine(text)}"`);
  }
  overLimit(problems, `${id}'s question`, text, LIMITS.question);
  const [fewest, most] = LIMITS.options;
  if (options.length < fewest || options.length > most) {
    problems.push(`${id} offers ${options.length} options, and a question offers ${fewest} or ${most}`);
  }
  const ids = new Set();
  for (const option of options) {
    if (!KEBAB.test(option.id) || option.id === OTHER) {
      problems.push(`${id}'s option id \`${option.id}\` must be lowercase words joined by hyphens, and never \`${OTHER}\``);
    }
    if (ids.has(option.id)) {
      problems.push(`${id} offers \`${option.id}\` twice`);
    }
    ids.add(option.id);
    overLimit(problems, `${id}'s option label "${shortLine(option.label)}"`, option.label, LIMITS.label);
    overLimit(problems, `${id}'s option \`${option.id}\``, option.does, LIMITS.does);
  }
  if (recommendation === null) {
    problems.push(`${id} has no "Recommended: \`<option>\`, <why>" line`);
  } else {
    if (!ids.has(recommendation.option)) {
      problems.push(`${id} recommends \`${recommendation.option}\`, which is not one of its options`);
    }
    if (recommendation.confidence !== undefined && !CONFIDENCE.has(recommendation.confidence)) {
      problems.push(`${id}'s confidence "${recommendation.confidence}" must be low, medium or high`);
    }
    overLimit(problems, `${id}'s recommendation`, recommendation.why, LIMITS.why);
  }
  return { id, text, about, options, recommendation };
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
  const questions = heads.map((head, index) =>
    questionFrom(head[1], head[2], section.slice(head.index + head[0].length, heads[index + 1]?.index ?? section.length), problems),
  );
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

// The render gate's verdict comment (render.mjs commentOf) starts with one of
// these markers.
export const RENDER_PASSED = "<!-- pbi-render passed -->";
export const RENDER_HELD = "<!-- pbi-render held -->";

// Whether the newest render verdict on the issue held its build back. Such a
// root's next build is the plain build (buildOf): every example of its
// test-first build is already closed, so a test-first build would do nothing,
// while the plain build's one session follows the direction it is given and
// may change any file.
export function renderHeld(comments) {
  const verdicts = (comments ?? [])
    .map(({ body }) => String(body ?? "").trimStart())
    .filter((body) => body.startsWith(RENDER_PASSED) || body.startsWith(RENDER_HELD));
  return verdicts.length > 0 && verdicts.at(-1).startsWith(RENDER_HELD);
}

// The errors dod-guard's record parser gives a body with no records at all:
// exactly what a spec body lacks by design. Read from the parser itself, so
// a reworded error in dod-guard cannot keep every spec root out of build.
function missingRecords(number) {
  return new Set(parseIssueBodyRecords("").errors.map((error) => `issue #${number} ${error}`));
}

// A classifier group for an unstructured spec root, read again: the missing
// records are no fault, every other reason stands (a refine request, an
// unreadable supersedes record). A spec with questions open waits for the
// owner's answers and the refine-spec pass that writes them in. A root left
// with no reason is ready for build, since the classifier decides refinement
// last, after the branch and the blockers.
export function specGroup(group, issue, structured = false) {
  if (group.kind !== "needs-refinement" || structured || specKind(issue?.body) === null) {
    return group;
  }
  const missing = missingRecords(group.rootIssueNumber);
  const reasons = group.reasons.filter((reason) => !missing.has(reason));
  if (criteriaOf(issue?.body).length === 0) {
    reasons.push(`issue #${group.rootIssueNumber} has no checkbox under ## Acceptance criteria for a build to deliver`);
  }
  if (questionsOf(issue?.body) !== "") {
    reasons.push(`issue #${group.rootIssueNumber} waits for the owner's answers to its questions under ${QUESTIONS_HEADING}`);
  }
  if (reasons.length > 0) {
    return { ...group, reasons };
  }
  return { ...group, kind: "eligible", status: group.projectStatus, reasons: [] };
}
