// review-pr "Judge", "Merge" and the build as goal-sdlc nodes: brief each
// lens on its own slots, give a refused judge or merge file its one correction
// round, and build the review payload.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { batchOfQuestions } from "./review-investigate.mjs";
import { at, attemptsOf, findings, headOf, inputs, readJson, readStage, stage, step, writeJson } from "./review-io.mjs";
import { LENSES, lensBrief, oneLine, planStatuses, refusedLenses, reviewer, STAGES } from "./review-steps.mjs";

// review-pr "Judge": the first round runs every lens on its own brief; the
// second reruns only the lenses whose result `candidates` refused.
export function judgePlan({ dir }) {
  const skip = Object.fromEntries(LENSES.map((lens) => [lens, "skip"]));
  const judge = readStage(dir, "judge");
  if (STAGES.slice(0, 4).some((name) => readStage(dir, name)?.state !== "ready")) {
    return JSON.stringify({ ...skip, state: "halt" });
  }
  if (judge?.state === "redo") {
    return JSON.stringify({ ...skip, ...Object.fromEntries(judge.redo.map((lens) => [lens, "run"])), state: "run" });
  }
  const plan = planStatuses(
    readJson(at(dir, "plan.json")),
    readJson(at(dir, "answers.json")).answers,
    batchOfQuestions(dir),
    attemptsOf(dir),
  );
  writeJson(at(dir, "plan.json"), plan);
  for (const lens of LENSES) {
    writeJson(at(dir, `brief-${lens}.json`), { answers: at(dir, "answers.json"), slots: lensBrief(plan, lens) });
  }
  return JSON.stringify({ ...Object.fromEntries(LENSES.map((lens) => [lens, "run"])), state: "run" });
}

function judgeResults(dir) {
  const problems = new Map();
  const results = [];
  for (const lens of LENSES) {
    const file = at(dir, `judge-${lens}.json`);
    try {
      const result = readJson(file);
      if (result?.reviewer !== reviewer(lens)) {
        throw new Error(`reviewer is ${JSON.stringify(result?.reviewer ?? null)}, not ${reviewer(lens)}`);
      }
      results.push(result);
    } catch (error) {
      problems.set(lens, `${reviewer(lens)}: ${file}: ${oneLine(error.message)}`);
    }
  }
  return { problems, results };
}

export function judged({ dir }) {
  return step(dir, "judge", () => {
    const round = (readStage(dir, "judge")?.round ?? 0) + 1;
    const { problems, results } = judgeResults(dir);
    if (problems.size === 0) {
      writeJson(at(dir, "results.json"), results);
      const files = inputs(dir);
      try {
        const built = findings([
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
        return stage(dir, "judge", { state: "ready", round, judged: built.judged, scanner: built.scanner });
      } catch (error) {
        const lenses = refusedLenses(error.message);
        if (lenses.length === 0) {
          throw error;
        }
        for (const lens of lenses) {
          problems.set(lens, error.message);
        }
      }
    }
    if (round >= 2) {
      throw new Error(`refused twice: ${[...problems.values()].join("; ")}`);
    }
    for (const [lens, problem] of problems) {
      writeFileSync(at(dir, `redo-${lens}.txt`), `${problem}\n`);
    }
    return stage(dir, "judge", { state: "redo", round, redo: [...problems.keys()] });
  });
}

export const settledLoop = (dir, name) => ({ out: "", code: readStage(dir, name)?.state === "redo" ? 1 : 0 });

// review-pr "Merge": with no judged finding and no scanner violation the merge
// file is empty and the pass is skipped.
export function mergePlan({ dir }) {
  if (STAGES.slice(0, 5).some((name) => readStage(dir, name)?.state !== "ready")) {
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
        `--scanner-comments-out=${at(dir, "scanner-comments.json")}`,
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
