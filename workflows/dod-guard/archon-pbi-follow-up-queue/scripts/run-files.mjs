// The files a pbi-follow-up-queue run keeps in its folder. collect writes the
// queue and what it chose, execute writes what each command printed, the
// judging session writes the verdicts, apply writes what it did, the tick's
// work node writes the worker run it started, and report reads them all, so
// it also reports a run whose nodes failed. report runs after a failed
// dod-guard pin, so this module imports nothing that loads dod-guard.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const readIfAny = (path) => (existsSync(path) ? readJson(path) : null);
export const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

export const queuePath = (dir) => join(dir, "queue.json");
export const collectedPath = (dir) => join(dir, "collected.json");
export const ranPath = (dir) => join(dir, "ran.json");
export const outputPath = (dir, issue) => join(dir, `output-${issue}.txt`);
export const verdictsPath = (dir) => join(dir, "verdicts.json");
export const appliedPath = (dir) => join(dir, "applied.json");
export const workPath = (dir) => join(dir, "work.json");
