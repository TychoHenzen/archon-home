import assert from "node:assert/strict";
import { test } from "node:test";
import { sweep } from "./reask.mjs";
import { waitStates } from "./waited.mjs";

const wait = (number, on) => ({ number, parkId: 10, act: "wait", on });
const snapshot = {
  repository: "o/r",
  issues: [
    { number: 482, state: "open" },
    { number: 490, state: "closed" },
  ],
};

// An idle build fire runs the sweep after its pick, so a wait read from
// GitHub every fire would grow its reads with the parks.
test("a wait takes its issue's state from the snapshot that holds it", () => {
  const plan = waitStates(
    [
      wait(500, "#482"),
      wait(496, "O/R#490"),
      wait(497, "x/y#482"),
      wait(498, "#700"),
      { number: 499, parkId: 11, act: "keep" },
    ],
    snapshot,
  );
  const opens = plan.map(({ number, open }) => [number, open]);
  assert.deepEqual(opens, [
    [500, true],
    [496, false],
    [497, null],
    [498, null],
    [499, undefined],
  ]);

  const calls = [];
  const record = (name, answer) => (...args) => {
    calls.push([name, args.at(-1)]);
    return answer;
  };
  const deps = {
    isOpen: record("open", false),
    park: (request) => record("unpark", { ok: true })(request.issue),
    now: () => 0,
  };
  const run = { plan, repository: "o/r", cwd: ".", deadline: 1 };
  const report = sweep(run, deps);

  assert.deepEqual(report.waiting, [500]);
  assert.deepEqual(report.unparked, [496, 497, 498]);
  assert.deepEqual(report.stuck, [499]);
  assert.deepEqual(calls, [
    ["unpark", 496],
    ["open", "x/y#482"],
    ["unpark", 497],
    ["open", "#700"],
    ["unpark", 498],
  ]);
});
