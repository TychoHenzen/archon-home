// review-pr "Investigate" and "Verify" as pbi-step nodes: dispatch up to
// SLOTS batches at a time, each up the model ladder until its answers file is
// well formed, merge and check the answers, and verify them once. A batch
// that used every rung, or that the verifier rejects, is given up with its
// questions unanswered, so the review still posts after one pass.
import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { citeFlags } from "./review-facts.mjs";
import { at, attemptsOf, findings, git, headOf, inputs, readJson, readStage, stage, step, writeJson } from "./review-io.mjs";
import { nextBatch, nextBatches, oneLine, SLOTS, STAGES, sendBatch, TRIES } from "./review-steps.mjs";

// How much of a given-up batch's failures its unanswered entries quote. The
// run's attempts.json keeps all of them.
const WHY_LIMIT = 160;

// The verifier's gap names the files and lines it checked, so the judge who
// settles a rejected question gets more of it than of a malformed file's
// problems.
const GAP_LIMIT = 600;

// The answers file of a batch given up: each question unanswered, saying why,
// so the judges settle it from the repository themselves.
function giveUp(dir, batch, searched) {
  const doc = readJson(at(at(dir, "batches"), `${batch}.json`));
  const answers = doc.questions.map(({ slot, id }) => ({ slot, id, status: "unanswered", searched }));
  writeJson(at(at(dir, "answers"), `${batch}.json`), {
    planHash: doc.planHash,
    headSha: doc.headSha,
    batch: doc.batch,
    answers,
  });
}

// The batches still to dispatch. A batch that used every rung is given up
// first, once, so it never stops the review.
function pendingBatches(dir) {
  const answersDir = at(dir, "answers");
  mkdirSync(answersDir, { recursive: true });
  const read = () =>
    findings([
      "pending",
      inputs(dir).plan,
      `--head=${headOf(dir)}`,
      `--answers-dir=${answersDir}`,
      ...citeFlags(dir),
    ]).pending;
  const pending = read();
  const attempts = attemptsOf(dir);
  const spent = pending.filter(({ batch }) => (attempts[batch]?.sent ?? 0) >= TRIES && !attempts[batch]?.gaveUp);
  if (spent.length === 0) {
    return pending;
  }
  const next = { ...attempts };
  for (const { batch, problems } of spent) {
    const why = oneLine(problems.join("; ")).slice(0, WHY_LIMIT);
    giveUp(dir, batch, `not investigated: this batch failed ${TRIES} times${why ? ` (${why})` : ""}`);
    next[batch] = { ...next[batch], gaveUp: true };
  }
  writeJson(at(dir, "attempts.json"), next);
  return read();
}

const SLOT_FIELDS = Object.freeze(["batch", "batch_file", "answers_file", "model", "agent", "failures"]);

// A wave's batches as the flat fields pbi-review-batch's slot nodes read:
// s0_batch, s0_model and so on. An unused slot's fields are empty, so its
// nodes skip.
function slotFields(dir, runs) {
  const fields = {};
  for (let index = 0; index < SLOTS; index += 1) {
    const run = runs[index];
    const values = run
      ? {
          ...run,
          batch_file: at(at(dir, "batches"), `${run.batch}.json`),
          answers_file: at(at(dir, "answers"), `${run.batch}.json`),
        }
      : {};
    for (const name of SLOT_FIELDS) {
      fields[`s${index}_${name}`] = values[name] ?? "";
    }
  }
  return fields;
}

// The inner loop's one wave: up to SLOTS batches, each recorded as sent once
// before any of them runs.
export function batchNext({ dir }) {
  return step(dir, "investigate", () => {
    const pending = pendingBatches(dir);
    const attempts = attemptsOf(dir);
    const runs = nextBatches(pending, attempts);
    if (runs.length === 0) {
      return JSON.stringify({ state: nextBatch(pending, attempts).state, facts_file: "", ...slotFields(dir, []) });
    }
    writeJson(
      at(dir, "attempts.json"),
      runs.reduce((sent, { batch }) => sendBatch(sent, batch), attempts),
    );
    const facts = readJson(at(dir, "brief.json")).gitFacts?.path ?? "";
    return JSON.stringify({ state: "run", facts_file: facts, ...slotFields(dir, runs) });
  });
}

// The inner loop's until_bash: exit 0 once no batch is left to dispatch. It
// asks the same question batch-next does, so a spent batch at the head of the
// list never ends the loop while a batch behind it still has a rung left.
export function batchLeft({ dir }) {
  return { out: "", code: batchesLeft(dir) ? 1 : 0 };
}

function batchesLeft(dir) {
  if (STAGES.slice(0, 2).some((name) => readStage(dir, name)?.state !== "ready")) {
    return false;
  }
  try {
    return nextBatches(pendingBatches(dir), attemptsOf(dir)).length > 0;
  } catch {
    return false;
  }
}

// Merges the batch answers files into answers.json, the file the judges read.
function mergeAnswers(dir) {
  return findings([
    "answers",
    inputs(dir).plan,
    `--head=${headOf(dir)}`,
    `--answers-dir=${at(dir, "answers")}`,
    ...citeFlags(dir),
    `--out=${at(dir, "answers.json")}`,
  ]);
}

// review-pr "Verify": merge the answers files, then require a clean checkout
// and an answers directory holding only batch answers files.
export function answers({ dir, repo }) {
  return step(dir, "investigate", () => {
    const next = nextBatch(pendingBatches(dir), attemptsOf(dir));
    if (next.state === "skip") {
      throw new Error(`batch ${next.batch} was given up, and its unanswered answers still did not pass: ${oneLine(next.failures)}`);
    }
    const answersDir = at(dir, "answers");
    const merged = mergeAnswers(dir);
    const dirty = git(repo, ["status", "--porcelain"]);
    if (dirty !== "") {
      throw new Error(`an investigator wrote in the checkout: ${oneLine(dirty)}`);
    }
    const batchNames = new Set(readdirSync(at(dir, "batches")));
    const stray = readdirSync(answersDir).filter((name) => !batchNames.has(name));
    if (stray.length > 0) {
      throw new Error(`an investigator wrote outside its answers file: ${stray.join(", ")}`);
    }
    return stage(dir, "investigate", { state: "ready", ...merged });
  });
}

// The review runs one pass, because the owner will not have one pull request
// hold the merge queue for hours: a batch the verifier rejects is not sent
// back. Its answers file moves aside, its questions become unanswered with the
// verifier's gap, and the lens judges settle them from the repository, as
// review-pr's Judge step does for any unanswered question. A given-up batch is
// never rejected: its questions are unanswered on purpose.
export function reject({ dir, failed }) {
  return step(dir, "verify", () => {
    const attempts = attemptsOf(dir);
    const list = JSON.parse(failed).filter(({ batch }) => attempts[batch]?.gaveUp !== true);
    if (list.length === 0) {
      return stage(dir, "verify", { state: "ready", rejected: [] });
    }
    const rejectedDir = at(dir, "rejected");
    mkdirSync(rejectedDir, { recursive: true });
    const next = { ...attempts };
    for (const { batch, gap } of list) {
      const file = at(at(dir, "answers"), `${batch}.json`);
      if (existsSync(file)) {
        renameSync(file, at(rejectedDir, `${batch}.json`));
      }
      giveUp(dir, batch, `the verifier rejected this batch's answers: ${oneLine(gap).slice(0, GAP_LIMIT)}`);
      const record = next[batch] ?? { sent: 0, gaps: [] };
      next[batch] = { ...record, gaps: [...record.gaps, gap], gaveUp: true };
    }
    writeJson(at(dir, "attempts.json"), next);
    mergeAnswers(dir);
    return stage(dir, "verify", { state: "ready", rejected: list.map(({ batch }) => batch) });
  });
}

// The verify loop's until_bash: exit 0 once the answers are verified or the
// review stopped.
export function verified({ dir }) {
  const investigate = readStage(dir, "investigate")?.state;
  const verify = readStage(dir, "verify")?.state;
  const stopped = STAGES.slice(0, 2).some((name) => readStage(dir, name)?.state !== "ready");
  return { out: "", code: stopped || investigate === "blocked" || verify === "ready" ? 0 : 1 };
}
