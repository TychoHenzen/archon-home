// The files a daily-review run keeps in its folder. collect writes the digest
// and what it chose, the review session writes the decisions, apply writes what
// it did, and report reads them all, so it also reports a run whose nodes
// failed.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const files = {
  digest: (dir) => join(dir, "digest.json"),
  collected: (dir) => join(dir, "collected.json"),
  decisions: (dir) => join(dir, "decisions.json"),
  applied: (dir) => join(dir, "applied.json"),
};
export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
