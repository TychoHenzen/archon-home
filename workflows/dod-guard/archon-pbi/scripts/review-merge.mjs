// Build and validate the final review payload after the lenses have settled.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { at, findings, headOf, inputs, readStage, stage, step, writeJson } from "./review-io.mjs";
import { payloadInputs } from "./review-judge-candidates.mjs";
import { stopped } from "./review-judge-plan.mjs";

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
        ...payloadInputs(files),
        `--merge=${at(dir, "merge.json")}`,
        files.answers,
        `--out=${at(dir, "payload.json")}`,
        `--files-out=${at(dir, "file-comments.json")}`,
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
