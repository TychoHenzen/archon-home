import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stepOf } from "./step.mjs";
import { pick } from "./testing/pbi-run.mjs";
import { runFailedStep } from "./limit.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";

const advanced = { outcome: "advanced", blocked: "", unblocks_when: "", summary: "done" };
const skipped = { outcome: "skip", blocked: "", unblocks_when: "", summary: "a chore" };

test("stepOf takes next-ticket's result from the stage that ended it", () => {
  const ready = { outcome: "ready" };
  const blockedTasks = stepOf({
    pick: pick("next-ticket"),
    start: ready,
    tasks: { state: "blocked", blocked: "task-2 failed" },
  });
  assert.deepEqual([blockedTasks.outcome, blockedTasks.blocked], ["blocked", "task-2 failed"]);
  const missing = stepOf({ pick: pick("next-ticket"), start: { outcome: "step-plan-missing", summary: "task-1" } });
  assert.equal(missing.outcome, "step-plan-missing");
  const finished = stepOf({ pick: pick("next-ticket"), start: ready, tasks: { state: "done" }, finish: advanced });
  assert.equal(finished.outcome, "advanced");
});

// A spec build (tdd.mjs) ends at whichever of its steps stopped it: the start,
// the example loop, the finish, or the draft pull request.
test("stepOf takes a spec build's result from the step that ended it", () => {
  const start = { outcome: "ready", summary: "codex/3-x: 2 of 2 examples left to build" };
  const done = { state: "done", blocked: "" };
  const pushed = { outcome: "ready", refactor: "kept", blocked: "", unblocks_when: "", summary: "pushed" };
  const spec = (extra) => stepOf({ pick: pick("next-ticket"), tddStart: start, tddState: null, tddFinish: null, buildSubmit: null, ...extra });
  const taken = { outcome: "blocked", blocked: "#3 is assigned to someone else", unblocks_when: "They hand it back.", summary: "taken" };
  const notStarted = spec({ tddStart: taken, tddState: { state: "blocked", blocked: "never started" } });
  assert.deepEqual([notStarted.outcome, notStarted.blocked], ["blocked", "#3 is assigned to someone else"]);
  const stuck = spec({ tddState: { state: "blocked", blocked: "Both tries failed for E1" } });
  assert.deepEqual([stuck.outcome, stuck.blocked, stuck.summary], ["blocked", "Both tries failed for E1", start.summary]);
  const unpushed = { ...pushed, outcome: "blocked", refactor: "none", blocked: "not on origin" };
  assert.equal(spec({ tddState: done, tddFinish: unpushed }).blocked, "not on origin");
  assert.equal(spec({ tddState: done, tddFinish: pushed, renderStart: skipped, buildSubmit: advanced }).outcome, "advanced");
  assert.match(spec({ tddState: done, tddFinish: pushed, buildSubmit: advanced }).blocked, /ended without reporting a result/u, "a render gate that never reported");
  assert.match(spec({ tddState: done, tddFinish: pushed }).blocked, /ended without reporting a result/u);
  assert.match(spec({}).blocked, /ended without reporting a result/u, "a state step that failed");
});

test("stepOf records a spec as advanced only once the step that asks the owner's questions ran", () => {
  const refine = { pick: pick("refine"), refine: null };
  assert.equal(stepOf({ ...refine, spec: advanced, gate: { state: "asked" } }).outcome, "advanced");
  assert.equal(stepOf({ ...refine, spec: advanced, gate: { state: "ready" } }).outcome, "advanced");
  assert.equal(stepOf({ ...refine, spec: advanced, gate: { state: "split" } }).outcome, "advanced");
  const failed = stepOf({ ...refine, spec: advanced, gate: null });
  assert.match(failed.blocked, /the step that asks the owner's questions ended without a result/u);
  const stopped = stepOf({ ...refine, spec: advanced, gate: { state: "blocked", blocked: "no marker" } });
  assert.deepEqual([stopped.outcome, stopped.blocked, stopped.summary], ["blocked", "no marker", "done"]);
  const closed = { ...advanced, outcome: "closed" };
  assert.equal(stepOf({ ...refine, spec: closed, gate: null }).outcome, "closed");
  assert.equal(stepOf({ pick: pick("refine"), refine: advanced, spec: null, gate: null }).outcome, "advanced");
});

test("stepOf reports a failed spec refinement with its original run error", () => {
  const failed = { node: "root__refine-spec", error: "Codex rejected gpt-6.2-sol: model_not_found" };
  const step = stepOf({ pick: pick("refine"), spec: null, gate: null }, failed);
  assert.deepEqual([step.outcome, step.blocked], ["blocked", "refine-spec failed: Codex rejected gpt-6.2-sol: model_not_found"]);
  assert.match(step.blocked, /refine-spec failed/u);
  assert.doesNotMatch(step.blocked, /ended without reporting a result/u);
});

test("stepOf carries Archon's failed refinement log into the report", (t) => {
  const logs = scratch(t, "pbi-step-failure-logs-");
  const error = "provider returned model_not_found before refinement output";
  const events = [
    { type: "workflow_start", workflow_name: "pbi-refine-work" },
    {
      type: "node_error",
      step: "root__refine-spec",
      error,
      execution: { lifecycle: { status: "failed", error } },
    },
  ];
  writeFileSync(join(logs, "run-1.jsonl"), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
  const failure = runFailedStep({ LOG_DIR: logs, WORKFLOW_ID: "run-1" });
  const step = stepOf({ pick: pick("refine"), spec: null, gate: null }, failure);
  assert.deepEqual([failure.node, step.outcome, step.blocked], ["root__refine-spec", "blocked", `refine-spec failed: ${error}`]);
});

test("stepOf leaves unrelated failed nodes to the ordinary missing-result path", () => {
  const failed = { node: "root__pick", error: "Project read failed" };
  const step = stepOf({ pick: pick("refine"), spec: null, gate: null }, failed);
  assert.match(step.blocked, /ended without reporting a result/u);
});

// The plain build (plain-cli.mjs) ends at whichever of its steps stopped it:
// the start, the implement session, the push check, or the draft pull request.
test("stepOf takes a plain build's result from the step that ended it", () => {
  const start = { outcome: "ready", branch: "codex/3-x", blocked: "", unblocks_when: "", summary: "codex/3-x: 2 acceptance criteria" };
  const pushed = { outcome: "ready", blocked: "", unblocks_when: "", summary: "pushed" };
  const plain = (extra) => stepOf({ pick: pick("next-ticket"), plainStart: start, implement: null, plainFinish: null, buildSubmit: null, ...extra });
  const taken = { outcome: "blocked", blocked: "#3 is assigned to someone else", unblocks_when: "They hand it back.", summary: "taken" };
  assert.equal(plain({ plainStart: taken }).blocked, "#3 is assigned to someone else");
  const unmet = { outcome: "blocked", blocked: "E2 cannot be met", unblocks_when: "", question: "Drop E2?", summary: "E1 done" };
  assert.deepEqual([plain({ implement: unmet }).blocked, plain({ implement: unmet }).question], ["E2 cannot be met", "Drop E2?"]);
  const dirty = { outcome: "blocked", blocked: "left uncommitted paths: a.js", unblocks_when: "", summary: "dirty" };
  assert.equal(plain({ implement: advanced, plainFinish: dirty }).blocked, "left uncommitted paths: a.js");
  assert.equal(plain({ implement: advanced, plainFinish: pushed, renderStart: skipped, buildSubmit: advanced }).outcome, "advanced");
  assert.match(plain({ implement: advanced, plainFinish: pushed }).blocked, /ended without reporting a result/u);
  assert.match(plain({}).blocked, /ended without reporting a result/u, "an implement session that failed");
});

// The render gate (render.mjs) stands between a pushed build and its draft
// pull request. A root it skips goes straight on; any other needs the show
// session's frames and a finish that passed them.
test("stepOf passes a build to its pull request only through the render gate", () => {
  const start = { outcome: "ready", branch: "codex/3-x", blocked: "", unblocks_when: "", summary: "codex/3-x" };
  const pushed = { outcome: "ready", blocked: "", unblocks_when: "", summary: "pushed" };
  const gate = (extra) =>
    stepOf({ pick: pick("next-ticket"), plainStart: start, implement: advanced, plainFinish: pushed, buildSubmit: null, ...extra });
  const ready = { outcome: "ready", blocked: "", unblocks_when: "", summary: "#3 is a feature" };
  const unseen = { outcome: "blocked", blocked: "#3's render check found what a player cannot see: E1", unblocks_when: "The build changes the game.", summary: "x" };
  const noFrames = { outcome: "blocked", blocked: "the capture failed twice", unblocks_when: "", question: "", summary: "no frames" };
  const cannot = { outcome: "blocked", blocked: "the branch has no capture tool", unblocks_when: "Someone adds it.", summary: "x" };
  assert.equal(gate({ renderStart: skipped, buildSubmit: advanced }).outcome, "advanced");
  assert.equal(gate({ renderStart: cannot }).blocked, "the branch has no capture tool");
  assert.equal(gate({ renderStart: ready, show: noFrames, renderFinish: unseen }).blocked, "the capture failed twice");
  assert.match(gate({ renderStart: ready, show: null }).blocked, /ended without reporting a result/u);
  const held = gate({ renderStart: ready, show: advanced, renderFinish: unseen, buildSubmit: advanced });
  assert.deepEqual([held.outcome, held.blocked], ["blocked", unseen.blocked], "a build the frames do not show never reaches its pull request");
  assert.match(gate({ renderStart: ready, show: advanced, renderFinish: null }).blocked, /ended without reporting a result/u);
  assert.equal(gate({ renderStart: ready, show: advanced, renderFinish: { ...ready, summary: "E1 shown" }, buildSubmit: advanced }).outcome, "advanced");
});

test("stepOf blocks a stage that ended without a result", () => {
  const step = stepOf({ pick: pick("review-pr"), review: null });
  assert.equal(step.outcome, "blocked");
  assert.match(step.blocked, /^The code review stage on #3 ended without reporting a result/u);
});

test("stepOf records a plan defect from the task loop or from finish", () => {
  const ready = { outcome: "ready" };
  const fromTasks = stepOf({
    pick: pick("next-ticket"),
    start: ready,
    tasks: { state: "plan-defect", blocked: "The step plan for task-3 does not list every file" },
  });
  assert.deepEqual([fromTasks.outcome, fromTasks.blocked], ["plan-defect", "The step plan for task-3 does not list every file"]);
  const fromFinish = stepOf({
    pick: pick("next-ticket"),
    start: ready,
    tasks: { state: "done" },
    finish: { outcome: "plan-defect", blocked: "a check runs only on a pull request", unblocks_when: "", summary: "s" },
  });
  assert.equal(fromFinish.outcome, "plan-defect");
});
