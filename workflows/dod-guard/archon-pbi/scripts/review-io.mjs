// The review-pr nodes' shared plumbing: process calls that turn a failure
// into one readable line, the review directory's files, and the stage files
// that record where a review stands.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";
import { oneLine, STAGES, thrownMessage } from "./review-steps.mjs";

const FINDINGS = dodGuardPath("skills/review-pr/scripts/review-findings.mjs");

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
export const at = (dir, name) => join(dir, name);
const readOr = (path, fallback) => (existsSync(path) ? readJson(path) : fallback);

// What the command wrote to stderr is kept for the failure and not passed on
// to this process's own: a refused plan would otherwise print its whole stack
// into the node's log beside the one line the stage records.
function run(cmd, args, cwd, failure) {
  const stdio = ["ignore", "pipe", "pipe"];
  try {
    return execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio });
  } catch (error) {
    throw new Error(failure(error.stderr || error.message));
  }
}

export const exec = (cmd, args, cwd) => run(cmd, args, cwd, oneLine);

export const git = (repo, args) => exec("git", args, repo).trim();
// gh for the review nodes' reads and writes. A read is asked again after a
// failure that passes on its own, and a write, such as posting the review,
// runs once (gh-read.mjs tells them apart). `seams` are the tests'.
export const reviewGh = (seams = {}) =>
  ghCalls({ ...seams, options: { maxBuffer: 256 * 1024 * 1024 }, failure: (args, said) => oneLine(said) });
export const gh = reviewGh();
// review-findings.mjs refuses by throwing, so its failure is the thrown
// message alone, without the stack Node prints after it.
export const findings = (args) => JSON.parse(run(process.execPath, [FINDINGS, ...args], undefined, thrownMessage));

export const stageFile = (dir, name) => at(dir, `stage-${name}.json`);
export const readStage = (dir, name) => readOr(stageFile(dir, name), null);

export function stage(dir, name, value) {
  writeJson(stageFile(dir, name), value);
  return JSON.stringify(value);
}

// Runs one step, unless an earlier step did not finish: then this one prints
// "halt" and writes nothing, so every later node of a stopped review is a no-op.
export function step(dir, name, body) {
  const earlier = STAGES.slice(0, STAGES.indexOf(name)).find((before) => readStage(dir, before)?.state !== "ready");
  if (earlier) {
    return JSON.stringify({ state: "halt" });
  }
  try {
    return body();
  } catch (error) {
    return stage(dir, name, { state: "blocked", blocked: oneLine(error.message) });
  }
}

export const inputs = (dir) => ({
  scan: `--scan=${at(dir, "scan.json")}`,
  diff: `--diff=${at(dir, "unified0.diff")}`,
  pbi: `--pbi=${at(dir, "pbi.json")}`,
  subIssues: `--sub-issues=${at(dir, "sub-issues.json")}`,
  plan: `--plan=${at(dir, "plan.json")}`,
  answers: `--answers=${at(dir, "answers.json")}`,
  results: `--results=${at(dir, "results.json")}`,
});

export const headOf = (dir) => readJson(at(dir, "brief.json")).head;
