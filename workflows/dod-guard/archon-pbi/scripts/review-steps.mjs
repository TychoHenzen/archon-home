// The decisions behind pbi-step's review-pr nodes, apart from their files and
// GitHub calls: which investigator batch runs next and on which tier, which
// plan status each question earns, what each lens judge is shown, which judge
// a refusal belongs to, and what the stage reports.

export const LENSES = Object.freeze(["feature", "design", "reliability", "hygiene"]);

export const reviewer = (lens) => `review-pr-${lens}`;

// The build accepts the `dod-guard:` prefix the Agent tool takes, so the lens
// written in a plan may carry it.
export function lensOf(name) {
  return String(name ?? "")
    .replace(/^dod-guard:/u, "")
    .replace(/^review-pr-/u, "");
}

// review-pr "Verify": a failed batch goes back once to the same agent, then once
// to stage-standard, and the third failure of the same check stops the review.
const RUNGS = Object.freeze([
  { model: "small", agent: "stage-cheap" },
  { model: "small", agent: "stage-cheap" },
  { model: "medium", agent: "stage-standard" },
]);

// `pending` is review-findings.mjs pending's list; `attempts` maps a batch to
// { sent, gaps }, where gaps are the verifier's rejections of earlier answers.
export function nextBatch(pending, attempts) {
  if (pending.length === 0) {
    return { state: "done" };
  }
  const [first] = pending;
  const record = attempts[first.batch] ?? { sent: 0, gaps: [] };
  const failures = record.sent === 0 ? "" : [...record.gaps, ...first.problems].join("\n");
  if (record.sent >= RUNGS.length) {
    return {
      state: "blocked",
      batch: first.batch,
      blocked:
        `The code review could not finish: one of its batches of review questions (batch ${first.batch}) ` +
        `failed ${record.sent} times, the last time on a stronger model. What went wrong: ${failures.replaceAll("\n", "; ")}`,
    };
  }
  return { state: "run", batch: first.batch, ...RUNGS[record.sent], failures, sent: record.sent + 1 };
}

export function sendBatch(attempts, batch) {
  const record = attempts[batch] ?? { sent: 0, gaps: [] };
  return { ...attempts, [batch]: { ...record, sent: record.sent + 1 } };
}

export function rejectBatches(attempts, failed) {
  const next = { ...attempts };
  for (const { batch, gap } of failed) {
    const record = next[batch] ?? { sent: 0, gaps: [] };
    next[batch] = { ...record, gaps: [...record.gaps, gap], rejected: (record.rejected ?? 0) + 1 };
  }
  return next;
}

// review-pr "Verify": `verified`, `repaired` when the batch passed only after a
// rejection, `unanswered` when the repository does not answer it. Statuses do
// not change the plan hash.
export function planStatuses(plan, answers, batchOf, attempts) {
  const answerOf = new Map(answers.map((answer) => [answer.id, answer]));
  const statusOf = (question) => {
    if (answerOf.get(question.id)?.status === "unanswered") {
      return "unanswered";
    }
    return (attempts[batchOf.get(question.id)]?.rejected ?? 0) > 0 ? "repaired" : "verified";
  };
  return plan.map((entry) =>
    entry.questions
      ? { ...entry, questions: entry.questions.map((question) => ({ ...question, status: statusOf(question) })) }
      : entry,
  );
}

// review-pr "Judge": a judge sees only its own lens's slots, each question's
// id, text and status, or the exclusion's lens and reason.
export function lensBrief(plan, lens) {
  return plan.flatMap((entry) => {
    if (entry.excluded) {
      return lensOf(entry.excluded.lens) === lens ? [{ slot: entry.slot, excluded: entry.excluded }] : [];
    }
    const questions = (entry.questions ?? [])
      .filter((question) => lensOf(question.lens) === lens)
      .map(({ id, question, status }) => ({ id, question, status }));
    return questions.length > 0 ? [{ slot: entry.slot, questions }] : [];
  });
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
export const STAGES = Object.freeze(["prep", "plan", "investigate", "verify", "judge", "build"]);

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
