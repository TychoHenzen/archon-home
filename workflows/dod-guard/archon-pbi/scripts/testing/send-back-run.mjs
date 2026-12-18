// The resolver's send-back of #50 to its merge (#191): the entry act leaves in
// the run's folder for the next route, and settle run as the settle node runs
// it on the step that carried the send-back.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REROUTE_FILE } from "../resolve.mjs";
import { taskRepo } from "./pbi-cli.mjs";
import { pbiIn, pick as stepPick } from "./pbi-run.mjs";
import { ISSUE, repository } from "./retry-run.mjs";

export const DIRECTION = "Rerun the failed lint check before you merge.";

// Records a send-back of #50 to `owner` in `dir`, with `note` as the
// resolver's own words.
export function sentBack(dir, note = DIRECTION, owner = "complete-pr") {
  const sent = { issue: ISSUE, owner, note, reason: "the lint check failed", followed: false };
  writeFileSync(join(dir, REROUTE_FILE), JSON.stringify([sent]));
}

const saved = (dir) => JSON.parse(readFileSync(join(dir, REROUTE_FILE), "utf8"));
export const followedIn = (dir) => saved(dir).map(({ followed }) => followed);

// Settle's run on the merge step of #50 that carried `pick`; `env` says whether
// a usage limit cut the step off.
export function settled(t, dir, { pick, env }) {
  const { repo } = taskRepo(t);
  const complete = { outcome: "advanced", blocked: "", unblocks_when: "", summary: "merged", question: "" };
  const step = join(dir, "step.json");
  writeFileSync(step, JSON.stringify({ pick: { ...stepPick("complete-pr"), issue: ISSUE, ...pick }, complete }));
  const flags = [`--step=${step}`, `--history=${join(dir, "history.json")}`, `--repository=${repository}`];
  const run = pbiIn(["settle", "--queue=merge", ...flags, `--repo=${repo}`], repo, env);
  assert.equal(run.status, 0, run.stderr);
}
