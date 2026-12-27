// Runs review.mjs for the tests that drive its commands. Its post command
// reads prep's output from a file in the run's folder (archon-home #123), so
// `prepFile` writes that file where the review node puts it. `env` adds to
// the command's environment, as fake-gh.mjs does to catch what it posts, and
// `input` is what the command reads on stdin, such as a session's reply.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { stage, writeJson } from "../review-io.mjs";
import { STAGES } from "../review-steps.mjs";

const REVIEW = fileURLToPath(new URL("../review.mjs", import.meta.url));

export function review(args, env = {}, input = "") {
  const run = spawnSync(process.execPath, [REVIEW, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    input,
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

// A review the earlier nodes finished: every stage ready, and the payload the
// build node wrote for the post. Returns the prep output that names it.
export function readyReview(dir, { head, payload, summary }) {
  const folder = join(dir, "review-pr-7");
  mkdirSync(folder, { recursive: true });
  for (const name of STAGES) {
    stage(folder, name, { state: "ready", recommendation: "COMMENT" });
  }
  writeJson(join(folder, "payload.json"), payload);
  return { state: "ready", dir: folder, head, summary };
}
