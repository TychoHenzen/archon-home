// The files a pbi-discovery-queue run keeps in its folder. collect writes the
// queue and what it chose, the deciding session writes the decisions, apply
// writes what it did, the tick's work node writes the worker run it started,
// and report reads them all, so it also reports a run whose nodes failed.
// report runs after a failed dod-guard pin, so this module imports nothing
// that loads dod-guard.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const readIfAny = (path) => (existsSync(path) ? readJson(path) : null);
export const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

export const queuePath = (dir) => join(dir, "queue.json");
export const decisionsPath = (dir) => join(dir, "decisions.json");
export const collectedPath = (dir) => join(dir, "collected.json");
export const appliedPath = (dir) => join(dir, "applied.json");
export const workPath = (dir) => join(dir, "work.json");
