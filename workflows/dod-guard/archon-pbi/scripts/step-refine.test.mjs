import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { runFailedStep } from "./limit.mjs";
import { stepOf } from "./step.mjs";
import { pick } from "./testing/pbi-run.mjs";

test("stepOf reports a failed spec refinement with its original run error", () => {
  const failed = { node: "root__refine-spec", error: "Codex rejected gpt-6.2-sol: model_not_found" };
  const step = stepOf({ pick: pick("refine"), spec: null, gate: null }, failed);
  assert.deepEqual(
    [step.outcome, step.blocked],
    ["blocked", "refine-spec failed: Codex rejected gpt-6.2-sol: model_not_found"],
  );
  assert.match(step.blocked, /refine-spec failed/u);
  assert.doesNotMatch(step.blocked, /ended without reporting a result/u);
});

test("stepOf carries Archon's failed refinement log into the report", (t) => {
  const logs = scratch(t, "pbi-step-failure-logs-");
  const error = "provider returned model_not_found before refinement output";
  const events = [
    { type: "workflow_start", workflow_name: "pbi-refine-work" },
    { type: "node_error", step: "root__refine-spec", error, execution: { lifecycle: { status: "failed", error } } },
  ];
  writeFileSync(join(logs, "run-1.jsonl"), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
  const failure = runFailedStep({ LOG_DIR: logs, WORKFLOW_ID: "run-1" });
  const step = stepOf({ pick: pick("refine"), spec: null, gate: null }, failure);
  assert.deepEqual(
    [failure.node, step.outcome, step.blocked],
    ["root__refine-spec", "blocked", `refine-spec failed: ${error}`],
  );
});

test("stepOf leaves unrelated failed nodes to the ordinary missing-result path", () => {
  const failed = { node: "root__pick", error: "Project read failed" };
  const step = stepOf({ pick: pick("refine"), spec: null, gate: null }, failed);
  assert.match(step.blocked, /ended without reporting a result/u);
});
