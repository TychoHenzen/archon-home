// Runs pbi.mjs settle on a checkout, for a fix-pr-review pass that stopped on
// a merge conflict (#111).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";

const PBI = fileURLToPath(new URL("../pbi.mjs", import.meta.url));
export const BLOCKED = "The merge of main conflicts in a.txt.";

// Returns the settle run: `(repo) => the settled record`. `env` is added to
// the environment of the run, which has no Archon log of its own.
export function stoppedFix(t, branch, env = {}) {
  const dir = scratch(t, "settle-");
  const step = join(dir, "step.json");
  const none = { blocked: "", unblocks_when: "" };
  const pick = { owner: "fix-pr-review", issue: 3, branch, ...none };
  const fix = { outcome: "blocked", blocked: BLOCKED, unblocks_when: "u" };
  writeFileSync(step, JSON.stringify({ pick, fix: { ...fix, summary: "s" } }));
  return (repo) => {
    const history = join(dir, "history.json");
    const flags = [`--step=${step}`, `--history=${history}`];
    flags.push("--repository=o/r", `--repo=${repo}`);
    const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...rest } = process.env;
    const args = [PBI, "settle", "--queue=merge", ...flags];
    const options = { cwd: repo, encoding: "utf8", env: { ...rest, ...env } };
    const result = spawnSync(process.execPath, args, options);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
}
