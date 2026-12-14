// Shared by the output-files tests: the workflow files whose nodes they run,
// a text over 40,000 characters, and a run's artifacts folder.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";

export const STEP = "archon-pbi-step/pbi-step.yaml";
export const TASK = "archon-pbi-task/pbi-task.yaml";
export const TDD = "archon-pbi-tdd-example/pbi-tdd-example.yaml";
export const INTERVIEW = "archon-quick-pbi-interview/quick-pbi-interview.yaml";
export const REFINE = "archon-quick-pbi-refine/quick-pbi-refine.yaml";

// Text over 40,000 characters, made of `sentence` repeated.
export const over40k = (sentence) =>
  sentence.repeat(Math.ceil(40_001 / sentence.length)).trim();

// A run's artifacts folder with the subfolders the earlier nodes made.
export function artifacts(t, ...folders) {
  const dir = scratch(t, "node-run-");
  for (const folder of folders) {
    mkdirSync(join(dir, folder), { recursive: true });
  }
  return dir;
}
