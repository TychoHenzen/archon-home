// review-pr "Judge", "Merge" and the build as pbi-step nodes: brief each
// lens on its own slots, check the answers each judge wrote for its own
// questions, give a refused judge or merge file its one correction round, and
// build the review payload.
//
// No investigator and no verifier runs before the judges. In the week to
// 2026-12-09 the verifier rejected at least one batch of investigator answers
// in 118 of its 162 passes, the judges then settled those questions
// themselves, and the two steps cost more than half of every review. So each
// judge answers its own lens's questions from the repository, and
// review-findings.mjs checks every citation as it checked an investigator's.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { settleCheckout } from "./review-checkout.mjs";
import { citeFlags } from "./review-facts.mjs";
import { at, findings, headOf, inputs, readJson, readStage, stage, step, writeJson } from "./review-io.mjs";
import {
  LENSES,
  lensBrief,
  lensByQuestion,
  oneLine,
  planStatuses,
  problemLenses,
  refusedLenses,
  reviewer,
  stagesBefore,
} from "./review-steps.mjs";

const answersFile = (dir, lens) => at(dir, `answers-${lens}.json`);
export function saveJudge({ dir, lens }, reply) {
  if (!LENSES.includes(lens)) throw new Error("Unknown review lens");
  const file = at(dir, `judge-${lens}.json`);
  try {
    if (reply.outcome !== "written") throw new Error(reply.summary || "Review blocked");
    const { slots } = readJson(at(dir, `brief-${lens}.json`));
    const remaining = new Map(slots.flatMap(({ slot, questions }) =>
      (questions ?? []).map(({ id }) => [id, slot])));
    const answers = reply.answers.map(({ id, status, path, line, fact, searched }) => {
      const slot = remaining.get(id);
      if (!remaining.delete(id)) throw new Error(`Unknown or duplicate question ${id}`);
      return status === "answered" ? { id, slot, status, path, line, fact } : { id, slot, status, searched };
    });
    if (remaining.size) throw new Error(`Missing answers for ${[...remaining.keys()].join(", ")}`);
    const result = JSON.parse(reply.result);
    if (result?.reviewer !== reviewer(lens)) throw new Error(`Expected reviewer ${reviewer(lens)}`);
    writeJson(answersFile(dir, lens), answers);
    writeJson(file, result);
  } catch (error) {
    writeJson(file, { problem: oneLine(error.message) });
  }
  return "";
}

const stopped = (dir, name) => stagesBefore(name).some((before) => readStage(dir, before)?.state !== "ready");

// review-pr "Judge": the first round runs every lens on its own brief; the
// second reruns only the lenses whose answers or result were refused.
export function judgePlan({ dir }) {
  const skip = Object.fromEntries(LENSES.map((lens) => [lens, "skip"]));
  const judge = readStage(dir, "judge");
  if (stopped(dir, "judge")) {
    return JSON.stringify({ ...skip, state: "halt" });
  }
  if (judge?.state === "redo") {
    return JSON.stringify({ ...skip, ...Object.fromEntries(judge.redo.map((lens) => [lens, "run"])), state: "run" });
  }
  const plan = readJson(at(dir, "plan.json"));
  const gitFacts = readJson(at(dir, "brief.json")).gitFacts?.path ?? "";
  for (const lens of LENSES) {
    const brief = { answers: answersFile(dir, lens), gitFacts, slots: lensBrief(plan, lens) };
    writeJson(at(dir, `brief-${lens}.json`), brief);
  }
  return JSON.stringify({ ...Object.fromEntries(LENSES.map((lens) => [lens, "run"])), state: "run" });
}

// What is wrong with each lens's files, by lens. One lens can have several
// problems, and its correction request quotes them all.
function problemList() {
  const byLens = new Map();
  return {
    byLens,
    add: (lens, problem) => byLens.set(lens, [...(byLens.get(lens) ?? []), problem]),
  };
}

function judgeResults(dir, problems) {
  const results = [];
  for (const lens of LENSES) {
    const file = at(dir, `judge-${lens}.json`);
    try {
      const result = readJson(file);
      if (result?.problem) throw new Error(result.problem);
      if (result?.reviewer !== reviewer(lens)) {
        throw new Error(`reviewer is ${JSON.stringify(result?.reviewer ?? null)}, not ${reviewer(lens)}`);
      }
      results.push(result);
    } catch (error) {
      problems.add(lens, `${reviewer(lens)}: ${file}: ${oneLine(error.message)}`);
    }
  }
  return results;
}

// Every judge's answers by question id. A lens with no question writes no
// answers file. A file that cannot be read, or that answers another lens's
// question, is that lens's problem.
function lensAnswers(dir, lensOfId, problems) {
  const byId = new Map();
  for (const lens of new Set(lensOfId.values())) {
    const file = answersFile(dir, lens);
    try {
      const raw = readJson(file);
      const wrapped = Array.isArray(raw?.value) && raw.Count === raw.value.length &&
        Object.keys(raw).length === 2;
      const list = wrapped ? raw.value : raw;
      if (!Array.isArray(list)) {
        throw new Error("is not a JSON array of answers");
      }
      for (const answer of list) {
        if (lensOfId.get(answer?.id) !== lens) {
          throw new Error(`answers ${JSON.stringify(answer?.id ?? null)}, which is not a question of this lens`);
        }
        if (byId.has(answer.id)) throw new Error(`duplicate answer for ${answer.id}`);
        byId.set(answer.id, answer);
      }
    } catch (error) {
      problems.add(lens, `${reviewer(lens)}: ${file}: ${oneLine(error.message)}`);
    }
  }
  return byId;
}

// review-findings.mjs checks answers one batch file at a time, so the judges'
// answers are sorted into the batches plan-check cut, and `pending` then
// applies the checks it applied to an investigator's file: every question
// answered once, each citation a real line of the checkout or of the Git
// facts file. A problem that names no question is not one a judge can
// correct, so it stops the review.
function checkAnswers(dir, plan, problems) {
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
      answers: ids.filter((id) => byId.has(id)).map((id) => byId.get(id)),
    });
  }
  const flags = [inputs(dir).plan, `--head=${headOf(dir)}`, `--answers-dir=${answersDir}`, ...citeFlags(dir)];
  for (const { batch, problems: found } of findings(["pending", ...flags]).pending) {
    for (const problem of found) {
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
  }
  return flags;
}

// Merges the checked answers into answers.json, saves each question's status
// in the plan, and builds the candidates from the four results.
function candidates(dir, plan, flags, results) {
  findings(["answers", ...flags, `--out=${at(dir, "answers.json")}`]);
  writeJson(at(dir, "plan.json"), planStatuses(plan, readJson(at(dir, "answers.json")).answers));
  writeJson(at(dir, "results.json"), results);
  const files = inputs(dir);
  return findings([
    "candidates",
    files.scan,
    files.diff,
    files.pbi,
    files.subIssues,
    files.plan,
    files.results,
    files.answers,
    `--out=${at(dir, "candidates.json")}`,
  ]);
}

export function judged({ dir }) {
  return step(dir, "judge", () => {
    const round = (readStage(dir, "judge")?.round ?? 0) + 1;
    settleCheckout(dir);
    const problems = problemList();
    const results = judgeResults(dir, problems);
    const plan = readJson(at(dir, "plan.json"));
    const flags = checkAnswers(dir, plan, problems);
    if (problems.byLens.size === 0) {
      try {
        const built = candidates(dir, plan, flags, results);
        return stage(dir, "judge", { state: "ready", round, judged: built.judged, scanner: built.scanner });
      } catch (error) {
        const lenses = refusedLenses(error.message);
        if (lenses.length === 0) {
          throw error;
        }
        for (const lens of lenses) {
          problems.add(lens, error.message);
        }
      }
    }
    const said = [...problems.byLens].map(([lens, list]) => [lens, list.join("; ")]);
    if (round >= 2) {
      throw new Error(`refused twice: ${said.map(([, problem]) => problem).join("; ")}`);
    }
    for (const [lens, problem] of said) {
      writeFileSync(at(dir, `redo-${lens}.txt`), `${problem}\n`);
    }
    return stage(dir, "judge", { state: "redo", round, redo: said.map(([lens]) => lens) });
  });
}

export const settledLoop = (dir, name) => ({ out: "", code: readStage(dir, name)?.state === "redo" ? 1 : 0 });

// review-pr "Merge": with no judged finding and no scanner violation the merge
// file is empty and the pass is skipped.
export function mergePlan({ dir }) {
  if (stopped(dir, "build")) {
    return JSON.stringify({ state: "halt", failures: "" });
  }
  const { judged: judgedCount, scanner } = readStage(dir, "judge");
  if (judgedCount + scanner === 0) {
    writeJson(at(dir, "merge.json"), { groups: [], scanner: [] });
    return JSON.stringify({ state: "skip", failures: "" });
  }
  const failures = existsSync(at(dir, "merge-error.txt")) ? readFileSync(at(dir, "merge-error.txt"), "utf8") : "";
  return JSON.stringify({ state: "run", failures });
}

export function build({ dir, merged }) {
  return step(dir, "build", () => {
    const round = (readStage(dir, "build")?.round ?? 0) + 1;
    const files = inputs(dir);
    try {
      const built = findings([
        "build",
        `--head=${headOf(dir)}`,
        files.scan,
        files.diff,
        files.pbi,
        files.subIssues,
        files.plan,
        files.results,
        `--merge=${at(dir, "merge.json")}`,
        files.answers,
        `--out=${at(dir, "payload.json")}`,
      ]);
      return stage(dir, "build", { state: "ready", round, ...built });
    } catch (error) {
      if (merged !== "run" || round >= 2) {
        throw error;
      }
      writeFileSync(at(dir, "merge-error.txt"), `${error.message}\n`);
      return stage(dir, "build", { state: "redo", round });
    }
  });
}
