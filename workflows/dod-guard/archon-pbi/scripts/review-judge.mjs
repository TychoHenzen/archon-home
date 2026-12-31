// Settle the four lens files together, but revise only refused lenses.
import { writeFileSync } from "node:fs";
import { settleCheckout } from "./review-checkout.mjs";
import { at, readJson, readStage, stage, step } from "./review-io.mjs";
import { refusedLenses } from "./review-steps.mjs";
import { candidates, judgeResults, problemList } from "./review-judge-candidates.mjs";
import { checkAnswers } from "./review-judge-answers.mjs";
export { judgePlan, saveJudge } from "./review-judge-plan.mjs";
export { build, mergePlan } from "./review-merge.mjs";

export function judged({ dir }) {
  return step(dir, "judge", () => {
    const round = (readStage(dir, "judge")?.round ?? 0) + 1;
    settleCheckout(dir);
    const problems = problemList();
    const plan = readJson(at(dir, "plan.json"));
    const results = judgeResults(dir, plan, problems);
    const flags = checkAnswers(dir, plan, problems);
    if (problems.byLens.size === 0) {
      try {
        const built = candidates(dir, { plan, flags, results });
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
