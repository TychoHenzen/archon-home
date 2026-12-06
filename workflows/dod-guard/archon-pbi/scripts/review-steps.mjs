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

// The ladder a batch climbs while its answers file is malformed: once more to
// the same agent, then once to stage-standard. A batch that fails all three is
// given up (review-investigate.mjs giveUp), its questions marked unanswered,
// and the review posts the rest. review-pr's Verify also sends a batch the
// verifier rejects back up this ladder; here it does not, because the owner
// wants one review in one pass, not a review that holds the merge queue for
// hours.
const RUNGS = Object.freeze([
  { model: "small", agent: "stage-cheap" },
  { model: "small", agent: "stage-cheap" },
  { model: "medium", agent: "stage-standard" },
]);

export const TRIES = RUNGS.length;

// `pending` is review-findings.mjs pending's list; `attempts` maps a batch to
// { sent, gaps }, where gaps are the verifier's rejections, which only a given-up
// batch has.
export function nextBatch(pending, attempts) {
  if (pending.length === 0) {
    return { state: "done" };
  }
  const [first] = pending;
  const record = attempts[first.batch] ?? { sent: 0, gaps: [] };
  const failures = record.sent === 0 ? "" : [...record.gaps, ...first.problems].join("\n");
  if (record.sent >= RUNGS.length) {
    return { state: "skip", batch: first.batch, failures };
  }
  return { state: "run", batch: first.batch, ...RUNGS[record.sent], failures, sent: record.sent + 1 };
}

// How many investigator batches run at once, each in its own session, the
// way the four lens judges run side by side. One batch at a time made the
// investigation most of a review: 14 batches took 75 minutes on write-off
// #124. Three keeps the provider's limits in reach while three projects'
// queues review at the same time.
export const SLOTS = 3;

// The batches the next wave runs: the first `slots` pending batches that
// still have a rung left, each on the rung it has reached. No batch is in a
// wave twice, and only batch-next writes attempts.json, between waves, so
// batches running side by side never overwrite each other's counts.
export function nextBatches(pending, attempts, slots = SLOTS) {
  return pending
    .map((entry) => nextBatch([entry], attempts))
    .filter((next) => next.state === "run")
    .slice(0, slots);
}

export function sendBatch(attempts, batch) {
  const record = attempts[batch] ?? { sent: 0, gaps: [] };
  return { ...attempts, [batch]: { ...record, sent: record.sent + 1 } };
}

// review-pr "Verify": `verified`, or `unanswered` when the repository does not
// answer it or its batch was given up. No batch is redone, so none is
// `repaired`. Statuses do not change the plan hash.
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
