// #181: the step that opens the draft pull request runs github-keeps.mjs, and
// the sessions are told the rule. The checks read the workflow's and the
// prompts' own text, since the sessions are not run here (github-keeps.test.mjs
// runs the script itself).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PACK, yamlNode } from "./testing/nodes.mjs";

const STEP = "archon-pbi-step/pbi-step.yaml";
const SCRIPT = "archon-pbi/scripts/github-keeps.mjs";
const read = (path) => readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");

test("E1: submit runs the read of the issue's Keeps lines on the issue, with the run's folder", () => {
  assert.ok(existsSync(join(PACK, SCRIPT)));
  const submit = read("archon-pbi-step/commands/submit.md");
  const call = submit.split("\n").find((line) => line.includes("github-keeps.mjs"));
  assert.ok(call, "submit.md does not run github-keeps.mjs");
  const start = `ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/${SCRIPT}" prove `;
  assert.ok(call.startsWith(start), call);
  for (const flag of ["--repository=$INPUTS.repository", "--issue=$INPUTS.issue", '--repo="$(pwd)"']) {
    assert.ok(call.includes(flag), `${flag} is missing from ${call}`);
  }
  const prose = submit.replace(/\s+/gu, " ");
  assert.match(prose, /read of that state from GitHub while the branch's head is the commit you submit/u);
  assert.match(prose, /When `proved` is `false`, leave the line unchecked and name it and its `reason` in `summary`/u);
  assert.match(prose, /a passing test at the branch's head commit that exercises that behavior/u);
});

test("E1: both submit nodes give the command the repository its script reads", () => {
  for (const id of ["build-submit", "submit"]) {
    const node = yamlNode(STEP, id);
    assert.ok(node.includes("command: submit"), id);
    assert.ok(node.includes('repository: "$INPUTS.repository"'), `${id} passes no repository`);
  }
});

test("the build session is not told to add a test for a Keeps line about GitHub state", () => {
  const implement = read("archon-pbi-step/commands/implement.md");
  const prose = implement.replace(/\s+/gu, " ");
  assert.match(prose, /something on GitHub, such as a comment that must stay in place, has no behavior/u);
  assert.match(prose, /of the code for a test to cover, so add no test for it/u);
});

test("the README says how a Keeps line about GitHub state is proved", () => {
  const readme = read("README.md");
  assert.match(readme, /whole claim is about GitHub state, such as a comment that must stay in\s+place/u);
  assert.match(readme, /`archon-pbi\/scripts\/github-keeps\.mjs`/u);
});
