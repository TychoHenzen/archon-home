// Build candidates only from complete lens results and verified answers.
import { normalizeRulingPaths } from "./review-answers.mjs";
import { requireLensResult } from "./review-result-validation.mjs";
import { at, findings, inputs, readJson, writeJson } from "./review-io.mjs";
import { LENSES, lensBrief, oneLine, planStatuses, reviewer } from "./review-steps.mjs";

// What is wrong with each lens's files, by lens. One lens can have several
// problems, and its correction request quotes them all.
export function problemList() {
  const byLens = new Map();
  return {
    byLens,
    add: (lens, problem) => byLens.set(lens, [...(byLens.get(lens) ?? []), problem]),
  };
}

export function judgeResults(dir, plan, problems) {
  const results = [];
  for (const lens of LENSES) {
    const file = at(dir, `judge-${lens}.json`);
    try {
      const result = readJson(file);
      if (result?.problem) throw new Error(result.problem);
      if (result?.reviewer !== reviewer(lens)) {
        throw new Error(`reviewer is ${JSON.stringify(result?.reviewer ?? null)}, not ${reviewer(lens)}`);
      }
      normalizeRulingPaths(result);
      requireLensResult(result, lensBrief(plan, lens));
      results.push(result);
    } catch (error) {
      problems.add(lens, `${reviewer(lens)}: ${file}: ${oneLine(error.message)}`);
    }
  }
  return results;
}

// These exact review inputs are shared by candidate and build validation.
export function payloadInputs(files) {
  return [files.scan, files.diff, files.pbi, files.subIssues, files.plan, files.results];
}

// Merges the checked answers into answers.json, saves each question's status
// in the plan, and builds the candidates from the four results.
export function candidates(dir, { plan, flags, results }) {
  findings(["answers", ...flags, `--out=${at(dir, "answers.json")}`]);
  writeJson(at(dir, "plan.json"), planStatuses(plan, readJson(at(dir, "answers.json")).answers));
  writeJson(at(dir, "results.json"), results);
  const files = inputs(dir);
  return findings([
    "candidates",
    ...payloadInputs(files),
    files.answers,
    `--out=${at(dir, "candidates.json")}`,
  ]);
}
