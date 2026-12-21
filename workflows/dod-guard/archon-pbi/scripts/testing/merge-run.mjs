// The merge node of pbi-step run as its own text, and complete.mjs on the flags
// it hands over, for the tests of what a merge reads (#157, #191). node and git
// are faked, so the flags are the real ones and no process runs.

import assert from "node:assert/strict";
import { parseArgs } from "../../../archon-shared/scripts/cli.mjs";
import { runCommand } from "../complete.mjs";
import { bashOf, quoted, runScript } from "./nodes.mjs";
import { repository, scratch } from "./retry-run.mjs";

export const STEP = "archon-pbi-step/pbi-step.yaml";
export const HEAD = "a".repeat(40);
// `node` prints the flags the merge node gives it, one a line.
const FAKES = `node() { printf '%s\\n' "$@"; }\ngit() { echo ${HEAD}; }`;

// The flags the merge node hands complete.mjs for `pick`, as it parses them.
export function flagsOf(t, pick) {
  const at = (name) => String(pick[name]);
  const substitutions = {
    "$pick.output.pull_request": at("pull_request"),
    "$pick.output.answer": at("answer"),
    "$pick.output.follow_up": at("follow_up"),
    "$pick.output.retry_note": at("retry_note"),
    "$pick.output.rerouted": String(pick.rerouted ?? 0),
    "$INPUTS.repository": quoted(repository),
  };
  const script = `${FAKES}\n${bashOf(STEP, "merge")}`;
  const run = runScript({ script, substitutions, dir: scratch(t) });
  assert.equal(run.status, 0, run.stderr);
  return parseArgs(run.stdout.trim().split("\n").slice(1));
}

// complete.mjs run on those flags, with every process it starts recorded.
export function merged(args) {
  const calls = [];
  const run = (_file, [script]) => {
    calls.push(script.split(/[\\/]/u).at(-1));
    const proof = { outcome: "ordinary", result: "finished", ok: true };
    return { status: 0, stdout: JSON.stringify(proof), stderr: "" };
  };
  return { result: JSON.parse(runCommand(args, run)), calls };
}
