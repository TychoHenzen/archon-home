// The JSON files and the flag that the pbi commands share: a node writes a
// file for a later node to read, and a command that names an issue takes its
// number from `--issue`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// The steps a run has settled so far, which its history file keeps, or none.
export function historyOf(path) {
  return existsSync(path) ? readJson(path) : [];
}

export function issueOf(issue) {
  const number = Number(issue);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${issue}`);
  }
  return number;
}
