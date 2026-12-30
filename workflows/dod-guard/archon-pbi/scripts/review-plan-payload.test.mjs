import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PLAN_ROUNDS, planOf, REFUSED_PLAN } from "./review-plan.mjs";
import { readJson, planDir, written, save } from "./testing/review-plan-fixture.mjs";
import { thrownMessage } from "./review-steps.mjs";
import { yamlNode } from "./testing/nodes.mjs";
import { folded } from "./testing/prompt-text.mjs";

const BLOCK = "archon-pbi-review-plan/pbi-review-plan.yaml";

test("planOf reads the plan array out of the wrappers a model puts around it", () => {
  const plan = [{ slot: "criterion:1" }];
  const text = JSON.stringify(plan);
  assert.deepEqual(planOf(text), plan);
  assert.deepEqual(planOf(JSON.stringify({ plan })), plan);
  assert.deepEqual(planOf(JSON.stringify({ value: plan, Count: 1 })), plan, "PowerShell's wrapper");
  assert.deepEqual(planOf(JSON.stringify(text)), plan, "a plan encoded twice");
  const two = { plan, other: [] };
  assert.deepEqual(planOf(JSON.stringify(two)), two, "two arrays are left for check-plan to refuse");
  assert.throws(() => planOf("not json"), SyntaxError);
  assert.deepEqual(planOf(text.slice(0, -1)), plan, "only the final array delimiter is missing");
  for (const broken of ['[{"slot":', '[{"slot":"x"} garbage', '[{"slot":"x"},']) {
    assert.throws(() => planOf(broken), SyntaxError);
  }
});

test("thrownMessage keeps the message of an uncaught error and drops its stack", () => {
  const stderr = [
    "file:///C:/pinned/scripts/lib/scanner-plan.mjs:92",
    "    throw new Error(`The review plan's scanner lists are refused; fix the plan: ${problems.join(\"; \")}`);",
    "          ^",
    "",
    "Error: The review plan's scanner lists are refused; fix the plan: question R7 omits S6 from mv.py",
    "    at requireScannerQuestions (file:///C:/pinned/scripts/lib/scanner-plan.mjs:92:11)",
    "    at ModuleJob.run (node:internal/modules/esm/module_job:561:25)",
    "",
    "Node.js v24.22.3",
  ].join("\n");
  const message = "The review plan's scanner lists are refused; fix the plan: question R7 omits S6 from mv.py";
  assert.equal(thrownMessage(stderr), message);
  assert.equal(thrownMessage("TypeError [ERR_X]: two\nlines\n    at x (y:1:1)"), "two lines");
  assert.equal(thrownMessage("fatal: not a git\n repository"), "fatal: not a git repository");
});

// Odd #55, run 4743ad84: all 136 rows returned with a missing final
// bracket, one literal slot annotated by the planner; the next round had
// no previous_plan scope, despite the prompt requiring it.
test("a missing array delimiter still requires every exact slot", (t) => {
  const { dir, good } = planDir(t);
  const slotsPath = join(dir, "slots.json");
  const slots = readJson(slotsPath);
  const more = Array.from({ length: 136 - slots.length }, (_, i) => ({
    slot: `file:quests/part-${i}.py`, kind: "file", text: `quests/part-${i}.py`,
  }));
  writeFileSync(slotsPath, JSON.stringify([...slots, ...more]));
  const rows = more.map(({ slot }) => ({
    slot, excluded: { lens: "review-pr-hygiene", reason: "Covered by a different question." },
  }));
  const full = [...good, ...rows];
  const malformed = [...full.slice(0, -1), { ...full.at(-1), slot: full.at(-1).slot + " (only removes lines)" }];
  const raw = written(malformed);
  raw.payload = raw.payload.slice(0, -1);
  assert.equal(full.length, 136);
  const first = save(dir, raw);
  assert.equal(first.state, "redo");
  assert.match(first.problem, /only removes lines/u);
  assert.equal(readJson(join(dir, REFUSED_PLAN)).length, 136);

  const missing = written(full.slice(0, -1));
  missing.payload = missing.payload.slice(0, -1);
  const second = save(dir, missing);
  assert.equal(second.state, "redo", "recovering punctuation never waives slot coverage");
  assert.match(second.problem, /part-/u);
  const third = save(dir, written(full));
  assert.equal(third.state, "ready", third.problem);
  assert.deepEqual(readJson(join(dir, "plan.json")), full);
});

test("the planner block passes the hold's reason and the refusal to the planner's prompt", () => {
  const node = yamlNode(BLOCK, "plan");
  assert.ok(node.includes('note: "$INPUTS.note"'), "the note");
  assert.ok(node.includes('correction: "$plan-state.output.correction"'), "the correction");
  const prompt = folded("archon-pbi-review-plan/commands/plan.md");
  assert.match(prompt, /\$INPUTS\.note/u);
  assert.match(prompt, /\$INPUTS\.correction/u);
  assert.match(prompt, /`previous_plan`/u);
  assert.match(prompt, /no `previous_plan` scope/u);
  assert.match(prompt, /Start a fresh whole plan/u);
  assert.match(prompt, /never a reason to return `blocked`/u);
  const loop = yamlNode("archon-pbi-step/pbi-step.yaml", "review-plan");
  assert.match(loop, new RegExp(`max_iterations: ${PLAN_ROUNDS}\\n`, "u"), "one loop turn per planner round");
  assert.match(loop, /include: pbi-review-plan\n/u);
});
