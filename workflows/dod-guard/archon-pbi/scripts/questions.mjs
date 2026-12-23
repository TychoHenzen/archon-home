// The owner's part on the spec path (spec.mjs): answering the design choices
// refine-spec could not settle from any source. pbi-step's gate node runs
// after refine-spec wrote a spec. A spec with questions under
// `## Questions for the owner` is parked and its questions go to the owner
// through pbi-ask, which asks each one as a choice of its own and posts every
// answer in one comment for the next refine-spec pass. A spec with no open
// question goes to Todo, and nobody is asked anything.
//
// pbi-ask's nodes call the rest of this module: the question node saves the
// questions as the body holds them, the loop shows one at a time and keeps
// each answer, and the record node posts them all and lifts the park. The
// answers go in one comment because the next step reads only the newest
// pending answer (ask.mjs pendingAnswer).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ghJson, inStatus, linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { retryingMove } from "../../archon-shared/scripts/retry-move.mjs";
import { lineup } from "./ahead.mjs";
import { askedIn, headed, postAnswer } from "./answers.mjs";
import { askOwner } from "./ask.mjs";
import { listComments, processRunner, runProcess } from "./discoveries.mjs";
import { EPIC_LABEL, wasSplit } from "./epic.mjs";
import { oneLine } from "./route.mjs";
import { clearLeftovers } from "./slices-file.mjs";
import { unreleased } from "./slices-text.mjs";
import {
  CHORE,
  criteriaOf,
  examplesOf,
  isSpecQuestion,
  QUESTIONS_HEADING,
  questionsFrom,
  questionsOf,
  specKind,
  specQuestion,
} from "./spec.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

export function readIssue(repository, issue, run = runProcess) {
  const path = `repos/${repository}/issues/${issue}`;
  const { title, body, labels } = ghJson(run, ["api", path], `reading #${issue}`);
  return {
    title: String(title ?? ""),
    body: String(body ?? ""),
    labels: (labels ?? []).map((label) => String(label?.name ?? label)),
    comments: listComments(run, repository, issue),
  };
}

// specGate tries this whole move again (retry-move.mjs), so its reads try once
// here: two layers of tries would make 25 of one failing read. `seam` lets a test
// give the spawn and the pause the reads go through.
export function toTodo(repository, issue, seam = {}) {
  const once = { pauses: [] };
  const run = processRunner({ ...seam, ...once });
  inStatus(run, { repository, issue, project: linkedProject(run, repository, once), name: "Todo" });
}

// The issue's open blockers that the build queue cannot take next
// (ahead.mjs nextToBuild), as `#<number>` or `owner/name#<number>`. The
// blockers are read from GitHub, since refine-spec may have linked one a
// moment ago; what each one waits for is read from the snapshot pbi-step's
// route took before refine-spec ran, in `dir`, the one the refine queue
// classifies by. A blocker the snapshot does not hold counts as not next.
function unreadyBlockers({ repository, issue, dir }) {
  const path = `repos/${repository}/issues/${issue}/dependencies/blocked_by?per_page=100`;
  const listed = ghJson(runProcess, ["api", path], `reading #${issue}'s blockers`);
  const line = lineup(JSON.parse(readFileSync(join(dir, "annotated.json"), "utf8")));
  return line.notNext(
    (listed ?? []).map((found) => ({
      repository: String(found?.repository_url ?? "").replace(/^.*\/repos\//u, ""),
      number: found?.number,
      state: found?.state,
    })),
  );
}

// A split that stopped before its comment leaves slices blocked by this issue
// (slices-file.mjs). When this pass keeps the issue whole instead, they would
// come free once it closes and do its work twice, so they go before the move to
// Todo. route's snapshot says whether there are any, so a pass with none reads
// nothing more from GitHub.
function dropLeftovers({ repository, issue, dir }) {
  const { issues } = JSON.parse(readFileSync(join(dir, "annotated.json"), "utf8"));
  if ((issues ?? []).some(({ body }) => unreleased(body)?.of === issue)) {
    clearLeftovers(runProcess, { repository, issue });
  }
}

const DEPS = {
  read: readIssue,
  leftovers: dropLeftovers,
  waits: unreadyBlockers,
  todo: toTodo,
  ask: askOwner,
  answer: postAnswer,
  park: parkIssue,
};

const problemOf = (error) => oneLine(error?.message ?? error);

// How many rounds of spec questions the owner has answered on the issue.
export const answeredRounds = (comments) =>
  (comments ?? []).filter(({ body }) => isSpecQuestion(askedIn(body) ?? "")).length;

// ASSUMPTION: one round of questions per issue. The pass after the owner's
// answers is final and decides whatever is left itself, as the queue did
// for every choice before 2026-12-05, so the owner is never asked twice about
// one issue. An owner who wants a say again comments on the issue.
const ROUNDS = 1;

// `state` says what the step node records: "ready" (in Todo), "asked" (the
// issue is parked on its questions), "split" (an issue refine-spec split,
// left where it is for its new issues to hold), "waits" (an issue linked
// behind work the build queue cannot take next, left where it is, with those
// blockers in `waits_for`) or "blocked" (with why). A blocked gate goes to
// the resolver like any other stop. An epic that was not split is blocked
// here, because this step is the only one that moves a spec to Todo.
// A spec that waits asks the owner nothing and stays out of Todo: its
// blockers hold it, and the refine queue takes it again, with its questions,
// once they are next to build (queue.mjs aheadOf). The check comes before
// the body's, because refine-spec stops without writing the body once it
// links such a blocker (refine-spec.md).
export function specGate({ repository, issue, cwd, dir }, deps = DEPS) {
  const blocked = (why) => ({ state: "blocked", blocked: why, problem: "" });
  const read = deps.read(repository, issue);
  if (wasSplit(read.comments)) {
    return { state: "split", blocked: "", problem: "" };
  }
  const waits = deps.waits({ repository, issue, dir });
  if (waits.length > 0) {
    return { state: "waits", blocked: "", problem: "", waits_for: waits.join(", ") };
  }
  if ((read.labels ?? []).includes(EPIC_LABEL)) {
    return blocked(`#${issue} is labelled ${EPIC_LABEL}, but refine-spec did not split it, so it cannot go to Todo`);
  }
  const kind = specKind(read.body);
  if (kind === null) {
    return blocked(`refine-spec reported #${issue} refined, but its body has no archon:spec marker`);
  }
  if (criteriaOf(read.body).length === 0) {
    return blocked(`refine-spec reported #${issue} refined, but its body has no checkbox under ## Acceptance criteria`);
  }
  if (kind !== CHORE && examplesOf(read.body) === "") {
    return blocked(`refine-spec reported #${issue} refined, but its body has no ## Examples section`);
  }
  const { questions, problems } = questionsFrom(read.body);
  // The round limit comes before the format check, so a second round is
  // stopped once, and refine-spec is never sent to repair questions nobody
  // will ask. The owner's answers were followed on the pass that wrote this
  // body, so the direction points refine-spec back at them on the issue.
  if (questionsOf(read.body) !== "" && answeredRounds(read.comments) >= ROUNDS) {
    const ids = questions.map(({ id }) => id).join(", ") || "its questions";
    return blocked(
      `refine-spec left ${ids} for the owner on #${issue}, but the owner already answered its one round of ` +
        `questions: follow the owner's answers in the answer comment on the issue, decide yourself whatever they ` +
        `left unanswered, ` +
        `write each choice under ## Design decisions, and remove ${QUESTIONS_HEADING}`,
    );
  }
  if (problems.length > 0) {
    return blocked(`#${issue}'s questions for the owner cannot be asked as written: ${problems.join("; ")}`);
  }
  if (questions.length === 0) {
    try {
      deps.leftovers({ repository, issue, dir });
    } catch (error) {
      return blocked(`the leftovers of an earlier split of #${issue} could not be closed: ${problemOf(error)}`);
    }
    try {
      retryingMove(() => deps.todo(repository, issue), { pause: deps.pause });
      return { state: "ready", blocked: "", problem: "" };
    } catch (error) {
      return blocked(`#${issue}'s spec is ready, but its Status could not be set to Todo: ${problemOf(error)}`);
    }
  }
  const asked = deps.ask({ repository, issue, question: specQuestion(issue, questions.length), cwd });
  if (!asked.parked) {
    return blocked(`the owner's questions on #${issue} could not be asked: ${asked.problem}`);
  }
  return { state: "asked", blocked: "", problem: asked.problem };
}

const questionsPath = (dir) => join(dir, "questions.json");
const answersPath = (dir) => join(dir, "answers.json");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// pbi-ask's question node for a spec question. The questions asked are the
// ones the body holds as the run starts. `kind` is "settled" when the body
// holds none that can be asked, which only a hand edit leaves while the issue
// is parked: the record node then lifts the park, and refine-spec reads the
// body again.
export function questionsShown({ repository, issue, question, dir }, deps = DEPS) {
  const read = deps.read(repository, issue);
  const { questions, problems } = questionsFrom(read.body);
  const ask = problems.length === 0 ? questions : [];
  mkdirSync(dir, { recursive: true });
  writeFileSync(questionsPath(dir), JSON.stringify({ repository, issue, title: read.title, questions: ask, problems }));
  writeFileSync(answersPath(dir), "[]");
  return { kind: ask.length > 0 ? "questions" : "settled", text: question, count: ask.length };
}

// Archon's select answer: {"decision": "<option id>", "text": "<words>"}.
// ASSUMPTION: an answer that cannot be read is kept as a choice of nothing,
// so the next refine-spec pass decides that question itself, as it does any
// question the owner left open, and the loop still reaches the end.
function choiceOf(answer) {
  try {
    const parsed = JSON.parse(String(answer ?? ""));
    return { decision: String(parsed?.decision ?? ""), text: String(parsed?.text ?? "").trim() };
  } catch {
    return { decision: "", text: "" };
  }
}

// One pass of pbi-ask's question loop. A pause must be the last node of a
// loop pass, so the owner's answer reaches this node on the pass after the
// one that asked: `answer` is that answer, empty on the first pass, and it
// is kept for the question it answered. The pass then shows the next
// question under the issue's title and a link to it (ask.mjs headed), with
// refine-spec's explanation after it, so the owner can answer without
// opening the issue, then its options and the option refine-spec
// recommends. A round of one question does not count itself. `state` is
// "done" once every question has its answer, which ends the loop without a
// wait.
// ASSUMPTION: a run that was already waiting when the explanation became
// required saved its questions without one, so a missing explanation is
// left out here and never stops such a run.
export function nextQuestion({ dir, answer }) {
  const { repository, issue, title, questions } = readJson(questionsPath(dir));
  const answers = readJson(answersPath(dir));
  if (String(answer ?? "").trim() !== "" && answers.length < questions.length) {
    answers.push({ id: questions[answers.length].id, ...choiceOf(answer) });
    writeFileSync(answersPath(dir), JSON.stringify(answers));
  }
  const question = questions[answers.length];
  if (!question) {
    const text = `All ${questions.length} questions on #${issue} are answered.`;
    return { state: "done", text, options: [], recommendation: { option: "", why: "" } };
  }
  const count = questions.length > 1 ? `Question ${answers.length + 1} of ${questions.length}` : "";
  const asked = [count, question.text, question.about].filter(Boolean).join("\n\n");
  // Archon shows the recommendation as "<option> (<confidence>). <why>", so
  // the reason starts a sentence of its own there.
  const { why } = question.recommendation;
  return {
    state: "ask",
    text: headed({ repository, issue, title, question: asked }),
    options: question.options,
    recommendation: { ...question.recommendation, why: why.charAt(0).toUpperCase() + why.slice(1) },
  };
}

// One line per question, for the issue and for the refine-spec pass that
// writes the answers in.
function answerLine(question, answer) {
  const asked = `${question.id}, "${question.text}"`;
  if (!answer || answer.decision === "") {
    return `- ${asked}: not answered.`;
  }
  const words = answer.text ? ` The owner added: "${answer.text}"` : "";
  const option = question.options.find(({ id }) => id === answer.decision);
  if (!option) {
    return `- ${asked}: **Other**, in the owner's words: "${answer.text || "(no words)"}"`;
  }
  return `- ${asked}: **${option.label}**, meaning ${option.does}${words}`;
}

export function answersText({ questions }, answers) {
  return questions.map((question, index) => answerLine(question, answers[index])).join("\n");
}

// pbi-ask's record node: every answer in one comment, then the park comes
// off, so the refine queue takes the issue and refine-spec writes the
// answers in. With nothing to ask, only the park comes off.
export function recordAnswers({ repository, issue, question, dir }, deps = DEPS) {
  const shown = readJson(questionsPath(dir));
  const answers = readJson(answersPath(dir));
  const problems = shown.problems.length > 0 ? [`nothing was asked: ${shown.problems.join("; ")}`] : [];
  const answered = shown.questions.length > 0;
  if (answered) {
    // Each write waits out a lost connection, as pbi.mjs answerCommand's do.
    waitOutOutage(() => deps.answer(repository, issue, question, answersText(shown, answers)));
  }
  const released = waitOutOutage(() => deps.park({ action: "unpark", repository, issue }));
  if (!released.ok) {
    problems.push(released.problem ?? "the park stayed on");
  }
  return { answered, unparked: released.ok, problem: problems.join("; ") };
}
