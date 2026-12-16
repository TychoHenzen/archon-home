// The files a pbi-upkeep-queue run keeps in its folder. preflight writes its
// problem, collect writes what it chose and the alerts it read, file writes
// what it did, and report reads them all, so it also reports a run whose nodes
// failed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const readIfAny = (path) => (existsSync(path) ? readJson(path) : null);
export const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

export const preflightPath = (dir) => join(dir, "preflight.json");
export const collectedPath = (dir) => join(dir, "collected.json");
export const alertsPath = (dir) => join(dir, "alerts.json");
export const appliedPath = (dir) => join(dir, "applied.json");
