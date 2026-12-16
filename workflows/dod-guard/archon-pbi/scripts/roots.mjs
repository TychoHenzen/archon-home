// The roots a run closed, or why it took none, which report cannot read from
// a failed close's output. close and the tick's work node write them, and
// pbi-report.mjs reads them. This module imports nothing that loads dod-guard,
// because the report runs after a failed pin has left the run with none.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "./pbi-io.mjs";

const ROOTS_FILE = "roots.json";

// The roots the run has recorded so far, or none.
export function rootsOf(dir) {
  const file = join(dir, ROOTS_FILE);
  return existsSync(file) ? readJson(file) : [];
}

// A close Archon runs again on resume replaces its root's entry.
export function recordRoot(dir, closed) {
  const others = rootsOf(dir).filter((root) => root.issue !== closed.issue);
  writeJson(join(dir, ROOTS_FILE), [...others, closed]);
}
