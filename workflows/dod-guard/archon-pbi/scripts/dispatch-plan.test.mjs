import assert from "node:assert/strict";
import { test } from "node:test";
import { HEARTBEAT_MS, intervalDecision, pickDecision, planStages, SLACK_MS } from "./dispatch-plan.mjs";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const ago = (ms) => ({ at: new Date(NOW - ms).toISOString() });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const daily = { name: "metrics", gate: "interval", intervalSeconds: 86400 };
const merge = { name: "merge", gate: "pick" };
const answer = (state, more = {}) => () => ({ state, issue: null, reason: `${state} reason`, ...more });

test("an interval stage with no schedule is left to a fire by hand", () => {
  const { action, reason } = intervalDecision({ ...daily, intervalSeconds: null }, undefined, NOW);
  assert.equal(action, "skip");
  assert.match(reason, /no schedule interval/u);
});

test("an interval stage the run has not seen waits one interval, whatever the record says", () => {
  assert.equal(intervalDecision(daily, undefined, NOW).action, "wait");
  assert.equal(intervalDecision(daily, { at: "not a time" }, NOW).action, "wait");
  assert.equal(intervalDecision(daily, { at: new Date(NOW + HOUR).toISOString() }, NOW).action, "wait");
  assert.match(intervalDecision(daily, undefined, NOW).reason, /starts in 24 hours/u);
});

test("an interval stage starts once its interval, less the slack, has passed", () => {
  const interval = 86400 * 1000;
  assert.equal(intervalDecision(daily, ago(interval), NOW).action, "fire");
  assert.equal(intervalDecision(daily, ago(interval - SLACK_MS), NOW).action, "fire");
  assert.equal(intervalDecision(daily, ago(interval - SLACK_MS - MINUTE), NOW).action, "skip");
  assert.match(intervalDecision(daily, ago(2 * HOUR), NOW).reason, /started 2 hours ago/u);
});

test("a queue stage starts when its preview pick found a root", () => {
  const decision = pickDecision(merge, ago(5 * MINUTE), { preview: answer("preview", { issue: 12 }), now: NOW });
  assert.deepEqual(decision, { action: "fire", reason: "#12 waits for it" });
});

test("a queue stage that is busy stays left alone, even past the heartbeat", () => {
  const decision = pickDecision(merge, ago(5 * HOUR), { preview: answer("busy"), now: NOW });
  assert.equal(decision.action, "skip");
  assert.match(decision.reason, /^busy: busy reason/u);
});

test("an idle queue stage starts only for its heartbeat, an hour after it last started", () => {
  const idle = answer("idle");
  assert.equal(pickDecision(merge, ago(HEARTBEAT_MS - SLACK_MS - MINUTE), { preview: idle, now: NOW }).action, "skip");
  assert.equal(pickDecision(merge, ago(HEARTBEAT_MS - SLACK_MS), { preview: idle, now: NOW }).action, "fire");
  const due = pickDecision(merge, ago(HEARTBEAT_MS), { preview: idle, now: NOW });
  assert.equal(due.action, "fire");
  assert.match(due.reason, /last started 60 minutes ago/u);
  assert.match(pickDecision(merge, undefined, { preview: idle, now: NOW }).reason, /has not started before/u);
});

test("a preview that fails or answers oddly starts the stage, so the stage decides", () => {
  const failing = () => {
    throw new Error("gh could not read\nthe repository");
  };
  const failed = pickDecision(merge, ago(MINUTE), { preview: failing, now: NOW });
  assert.equal(failed.action, "fire");
  assert.match(failed.reason, /preview pick failed \(gh could not read the repository\)/u);
  const odd = pickDecision(merge, ago(MINUTE), { preview: answer("surprise"), now: NOW });
  assert.equal(odd.action, "fire");
  assert.match(odd.reason, /answered surprise/u);
});

test("planStages decides each stage in order and asks only the queue stages for a preview", () => {
  const asked = [];
  const stages = [
    { ...merge, id: "m", file: "m.json" },
    { ...daily, id: "d", file: "d.json" },
    { name: "cleanup", gate: "interval", intervalSeconds: 21600, id: "c", file: "c.json" },
  ];
  const state = { stages: { cleanup: ago(7 * HOUR) } };
  const preview = (stage) => {
    asked.push(stage.name);
    return { state: "preview", issue: 3, reason: "" };
  };
  const { decisions, remember } = planStages({ stages, state, now: NOW, preview });
  assert.deepEqual(asked, ["merge"]);
  assert.deepEqual(decisions.map(({ stage, action }) => [stage, action]), [
    ["merge", "fire"],
    ["metrics", "wait"],
    ["cleanup", "fire"],
  ]);
  const first = { stage: "merge", id: "m", file: "m.json", action: "fire", reason: "#3 waits for it" };
  assert.deepEqual(decisions[0], first);
  assert.deepEqual(remember, ["metrics"]);
});
