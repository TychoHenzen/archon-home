// Fixtures for the tests of the test-first build's finish step (#137): a
// checkout whose examples are all covered, a commit GitHub does not have yet,
// and a run of the workflow's finish node.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { newState } from "../tdd.mjs";
import { BRANCH } from "./kept.mjs";
import { commitFile, issueBranch } from "./origin.mjs";

const CLI = fileURLToPath(new URL("../tdd-cli.mjs", import.meta.url));
const COMMIT_MESSAGE = "Pass E1 case 1 (#3)\n\nCycle: E1";

// A checkout on the issue's branch, which GitHub holds level with the base,
// and the state folder of a build whose only example is covered.
export function covered(t) {
  const { repo, origin, base } = issueBranch(t, BRANCH);
  const dir = scratch(t, "tdd-finish-state-");
  const examples = [{ id: "E1", name: "a file is kept" }];
  const state = newState({
    issue: 3,
    repository: "o/r",
    branch: BRANCH,
    base,
    examples,
    done: new Set(["E1"]),
  });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { repo, origin, dir };
}

// One commit on the issue's branch that GitHub does not have yet.
export function builtCommit(run) {
  return commitFile(run.repo, "built.txt", COMMIT_MESSAGE);
}

// The workflow's finish node.
export function finish({ repo, dir }) {
  const args = [CLI, "finish", `--dir=${dir}`, `--repo=${repo}`];
  const result = spawnSync(process.execPath, args, {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
