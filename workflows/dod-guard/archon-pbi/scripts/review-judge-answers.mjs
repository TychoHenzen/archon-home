// Check the questions and citations each lens owns against the pinned core.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { answerList, batchAnswers } from "./review-answers.mjs";
import { citeFlags } from "./review-facts.mjs";
import { at, findings, headOf, inputs, readJson, writeJson } from "./review-io.mjs";
import { lensByQuestion, oneLine, problemLenses, reviewer } from "./review-steps.mjs";
import { answersFile } from "./review-judge-plan.mjs";

function collectAnswers(list, { lens, lensOfId, byId }) {
  for (const answer of list) {
    if (lensOfId.get(answer?.id) !== lens) {
      throw new Error(`answers ${JSON.stringify(answer?.id ?? null)}, which is not a question of this lens`);
    }
    if (byId.has(answer.id)) throw new Error(`duplicate answer for ${answer.id}`);
    byId.set(answer.id, answer);
  }
}

// Every judge's answers by question id. A lens with no question writes no
// answers file. A file that cannot be read, or that answers another lens's
// question, is that lens's problem.
function lensAnswers(dir, lensOfId, problems) {
  const byId = new Map();
  for (const lens of new Set(lensOfId.values())) {
    const file = answersFile(dir, lens);
    try {
      const list = answerList(readJson(file));
      collectAnswers(list, { lens, lensOfId, byId });
    } catch (error) {
      problems.add(lens, `${reviewer(lens)}: ${file}: ${oneLine(error.message)}`);
    }
  }
  return byId;
}

function reportProblem({ dir, batch, problem, idsOf, lensOfId, problems }) {
  const lenses = problemLenses(problem, idsOf.get(batch) ?? [], lensOfId);
  if (lenses.length === 0) {
    throw new Error(`the answers of batch ${batch} cannot be checked: ${oneLine(problem)}`);
  }
  // A judge never sees a batch, so the batch name comes off the problem.
  const said = oneLine(problem).replace(new RegExp(`^${batch}: `, "u"), "");
  for (const lens of lenses) {
    problems.add(lens, `${reviewer(lens)}: ${answersFile(dir, lens)}: ${said}`);
  }
}

function reportPending(pending, context) {
  for (const { batch, problems: found } of pending) {
    for (const problem of found) {
      reportProblem({ ...context, batch, problem });
    }
  }
}

// review-findings.mjs checks answers one batch file at a time, so the judges'
// answers are sorted into the batches plan-check cut, and `pending` then
// applies the checks it applied to an investigator's file: every question
// answered once, each citation a real line of the checkout or of the Git
// facts file. A problem that names no question is not one a judge can
// correct, so it stops the review.
export function checkAnswers(dir, plan, problems) {
  const lensOfId = lensByQuestion(plan);
  const byId = lensAnswers(dir, lensOfId, problems);
  const answersDir = at(dir, "answers");
  rmSync(answersDir, { recursive: true, force: true });
  mkdirSync(answersDir, { recursive: true });
  const idsOf = new Map();
  for (const name of readdirSync(at(dir, "batches"))) {
    const doc = readJson(at(at(dir, "batches"), name));
    const ids = doc.questions.map(({ id }) => id);
    idsOf.set(doc.batch, ids);
    writeJson(at(answersDir, name), {
      planHash: doc.planHash,
      headSha: doc.headSha,
      batch: doc.batch,
      answers: batchAnswers(doc.questions, byId),
    });
  }
  const flags = [inputs(dir).plan, `--head=${headOf(dir)}`, `--answers-dir=${answersDir}`, ...citeFlags(dir)];
  reportPending(findings(["pending", ...flags]).pending, { dir, idsOf, lensOfId, problems });
  return flags;
}
