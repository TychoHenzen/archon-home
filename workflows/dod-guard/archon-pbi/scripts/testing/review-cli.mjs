// Runs review.mjs for the tests that drive its commands. Its post command
// reads prep's output from a file in the run's folder (archon-home #123), so
// `prepFile` writes that file where the review node puts it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REVIEW = fileURLToPath(new URL("../review.mjs", import.meta.url));

export function review(args) {
  const run = spawnSync(process.execPath, [REVIEW, ...args], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout ? JSON.parse(run.stdout) : null;
}

// Writes prep's output where the review node puts it, in the run's folder,
// and returns its path. An empty output is the prep that never ran.
export function prepFile(dir, prep) {
  const file = join(dir, "prepped.json");
  writeFileSync(file, prep === "" ? "" : JSON.stringify(prep));
  return file;
}
