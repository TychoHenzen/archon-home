// The decisions behind pbi-step's review-pr nodes, apart from their files and
// GitHub calls: which plan status each question earns, what each lens judge
// is shown, which judge a refusal or a bad answer belongs to, and what the
// stage reports.

export const LENSES = Object.freeze(["feature", "design", "reliability", "hygiene"]);

export const reviewer = (lens) => `review-pr-${lens}`;

// The build accepts the `dod-guard:` prefix the Agent tool takes, so the lens
// written in a plan may carry it.
export function lensOf(name) {
  return String(name ?? "")
    .replace(/^dod-guard:/u, "")
    .replace(/^review-pr-/u, "");
}

// review-pr "Verify": `verified` for a question its judge answered with a
// citation review-findings.mjs checked, or `unanswered` when the judge found
// the repository does not answer it. No answer is redone after the checks
// pass, so none is `repaired`. Statuses do not change the plan hash.
export function planStatuses(plan, answers) {
  const answerOf = new Map(answers.map((answer) => [answer.id, answer]));
  const statusOf = (question) => (answerOf.get(question.id)?.status === "unanswered" ? "unanswered" : "verified");
  return plan.map((entry) =>
    entry.questions
      ? { ...entry, questions: entry.questions.map((question) => ({ ...question, status: statusOf(question) })) }
      : entry,
  );
}

// review-pr "Judge": a judge sees only its own lens's slots, each question's
// id, text and the files the planner named for it, or the exclusion's lens
// and reason. No question's risk or status reaches it.
export function lensBrief(plan, lens) {
  return plan.flatMap((entry) => {
    if (entry.excluded) {
      return lensOf(entry.excluded.lens) === lens ? [{ slot: entry.slot, excluded: entry.excluded }] : [];
    }
    const questions = (entry.questions ?? [])
      .filter((question) => lensOf(question.lens) === lens)
      .map(({ id, question, files }) => ({ id, question, files }));
    return questions.length > 0 ? [{ slot: entry.slot, questions }] : [];
  });
}

// The lens that answers each of the plan's questions, by question id.
export function lensByQuestion(plan) {
  return new Map(
    plan.flatMap((entry) => (entry.questions ?? []).map((question) => [question.id, lensOf(question.lens)])),
  );
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// review-findings.mjs names the question in each problem it finds with an
// answer ("missing answer for F1", "F1: answered without a path"), so the one
// correction request goes to the lens that owns that question. An empty list
// means the problem names none of these questions.
export function problemLenses(problem, ids, lensOfId) {
  const named = ids.filter((id) => new RegExp(`(^|[^\\w-])${escaped(id)}([^\\w-]|$)`, "u").test(problem));
  return [...new Set(named.map((id) => lensOfId.get(id)))];
}

// `candidates` names the reviewer in each refusal, so the one correction
// request goes to that judge alone.
export function refusedLenses(message) {
  const named = [...String(message).matchAll(/review-pr-(feature|design|reliability|hygiene)\b/gu)].map(
    (match) => match[1],
  );
  return LENSES.filter((lens) => named.includes(lens));
}

// The stage files every review step writes, in order. The first one missing or
// not ready is where the review stopped.
export const STAGES = Object.freeze(["prep", "plan", "judge", "build"]);

// The stages that must be ready before `name` runs.
export const stagesBefore = (name) => STAGES.slice(0, STAGES.indexOf(name));

export function stoppedAt(states) {
  for (const name of STAGES) {
    const state = states[name];
    if (state?.state !== "ready") {
      return { name, blocked: state?.blocked || `review-pr stopped before its ${name} step finished` };
    }
  }
  return null;
}

export function oneLine(text) {
  return String(text).replace(/\s+/gu, " ").trim();
}

const THROWN = /^(?:\w+)?Error(?: \[\w+\])?: /u;

// What a failed Node script said. An uncaught error prints the source line
// that threw, the error and its stack, and only the error's message is for a
// reader: a planner or judge is given it as its correction, and the stack of
// run 6114bc9b's refusal was six times as long as the message. Text with no
// uncaught error is returned whole, on one line.
export function thrownMessage(text) {
  const lines = String(text).split(/\r?\n/u);
  const start = lines.findIndex((line) => THROWN.test(line));
  if (start === -1) {
    return oneLine(text);
  }
  const said = lines.slice(start);
  const stack = said.findIndex((line) => /^\s+at /u.test(line));
  return oneLine((stack === -1 ? said : said.slice(0, stack)).join(" ").replace(THROWN, ""));
}
