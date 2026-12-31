// Exact same recorded evidence is read for validation and application. No writes here.
import { existsSync, readFileSync } from "node:fs";
import { outputPath, queuePath, ranPath, readJson, verdictsPath } from "./run-files.mjs";
import { checkVerdicts } from "./verdicts.mjs";

const outputOf = (dir, issue) => {
  const file = outputPath(dir, issue);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

export function readVerdictInputs(dir) {
  const queue = readJson(queuePath(dir));
  const ran = readJson(ranPath(dir));
  const { verdicts } = readJson(verdictsPath(dir));
  return {
    queue,
    ran: new Map(Object.entries(ran).map(([issue, one]) => [Number(issue), one])),
    outputs: new Map(queue.followUps.map(({ issue }) => [issue, outputOf(dir, issue)])),
    verdicts,
  };
}

export function validateCommand({ dir }) {
  try {
    const { queue, verdicts, ...observed } = readVerdictInputs(dir);
    const problems = checkVerdicts(queue, observed, verdicts);
    return JSON.stringify({ valid: problems.length === 0, problems: problems.join("; ") });
  } catch (error) {
    return JSON.stringify({ valid: false, problems: `Cannot read verdict evidence: ${error.message}` });
  }
}
