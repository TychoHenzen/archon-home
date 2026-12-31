// #135: the step workflow hands a retried root's direction to every stage it
// can run, and each stage's command reads it. The checks read the workflow's
// own text, since the stages' sessions are not run here (retry-routes.test.mjs
// runs the routes themselves).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PACK, yamlNode } from "./testing/nodes.mjs";

const STEP = "archon-pbi-step/pbi-step.yaml";
const TDD = "archon-pbi-tdd-example/pbi-tdd-example.yaml";
const read = (path) =>
  readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");

test("E2: the step hands the session's pick the same direction", () => {
  // route's retry note is assigned to a variable, which the flag quotes.
  const assessRead = yamlNode(STEP, "assess-read");
  assert.match(assessRead, /\n\s+retry_note=\$route\.output\.retry_note\n/u);
  assert.ok(assessRead.includes('--retry-note="$retry_note"'));
  const session = yamlNode(STEP, "assess-session");
  assert.ok(session.includes('note: "$route.output.note"'));
  const base = /const base = \{[^}]*retry_note: 0[^}]*\.\.\.routed \}/u;
  assert.match(yamlNode(STEP, "pick"), base, "pick keeps the route's note");
  for (const id of ["route", "pick"]) {
    assert.match(yamlNode(STEP, id), /retry_note: \{ type: integer \}/u, id);
  }
});

// Every stage a retried root can run that follows a direction: the node that
// starts it and the command it reads. The render check and the scripted
// merge take no direction of their own.
const STAGES = {
  refine: "refine",
  "refine-spec": "refine-spec",
  start: "next-ticket-start",
  finish: "next-ticket-finish",
  implement: "implement",
  "build-submit": "submit",
  submit: "submit",
  fix: "fix",
  complete: "complete",
  triage: "triage",
  repair: "repair",
  examples: "",
  "review-plan": "",
};

// Every stage takes the pick's note. For a review's planner the pick holds only
// the hold's reason, since the owner's answer and the follow-up wait for the
// next step that follows them (#157, review-direction.test.mjs).
test("every stage a retried root can run follows the route's direction", () => {
  for (const [id, command] of Object.entries(STAGES)) {
    const node = yamlNode(STEP, id);
    const note = 'note: "$pick.output.note"';
    assert.ok(node.includes(note), id);
    if (command) {
      const text = read(`archon-pbi-step/commands/${command}.md`);
      const reads = /Direction for this step[^$]*\$INPUTS\.note/u;
      assert.match(text, reads, command);
    }
  }
  assert.match(yamlNode(TDD, "tester"), /note: "\$INPUTS\.note"/u);
});

test("spec refinement uses the accessible tier and its failure-safe report binding", () => {
  assert.match(yamlNode(STEP, "refine-spec"), /\n\s+model: medium\n/u);
  assert.match(yamlNode(STEP, "refine-spec"), /mutates_checkout: false/u);
  assert.match(yamlNode(STEP, "refine-spec"), /refine-files\.json/u);
  const inputs = yamlNode(STEP, "refine-spec-inputs");
  assert.ok(inputs.includes("issue=$pick.output.issue"));
  assert.ok(inputs.includes('repository=$INPUTS.repository'));
  assert.ok(inputs.includes('--issue="$issue"'));
  assert.ok(inputs.includes('--repository="$repository"'));
  const apply = yamlNode(STEP, "apply-spec");
  assert.ok(apply.includes("issue=$pick.output.issue"));
  assert.ok(apply.includes('repository=$INPUTS.repository'));
  assert.ok(apply.includes('--issue="$issue"'));
  assert.ok(apply.includes('--repository="$repository"'));
  assert.match(yamlNode(STEP, "keep-spec"), /depends_on: \[apply-spec\]/u);
  assert.match(yamlNode(STEP, "step"), /spec: \{ from: "\$keep-spec\.output", if_skipped: null \}/u);
  const files = JSON.parse(read("archon-pbi/refine-files.json"));
  assert.deepEqual(Object.keys(files), ["archon-restricted", "refine-files"]);
  const prepare = read("archon-pbi/scripts/refine-spec-prepare.mjs");
  assert.match(prepare, /"issue",\s+"view",\s+context\.issue/u);
  const publish = read("archon-pbi/scripts/refine-spec-publish.mjs");
  assert.match(publish, /validateSpec\(readFileSync\(file, "utf8"\)\)/u);
  assert.match(publish, /readback\.body !== body/u);
});
