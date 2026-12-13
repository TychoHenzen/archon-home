// The JSON files and the flag that the pbi commands share: a node writes a
// file for a later node to read, and a command that names an issue takes its
// number from `--issue`.
import { readFileSync, writeFileSync } from "node:fs";

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

export function issueOf(issue) {
  const number = Number(issue);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${issue}`);
  }
  return number;
}
