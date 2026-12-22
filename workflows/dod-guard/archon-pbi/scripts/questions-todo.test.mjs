import assert from "node:assert/strict";
import { test } from "node:test";
import { retryingMove } from "../../archon-shared/scripts/retry-move.mjs";
import { toTodo } from "./questions.mjs";

const NO_MEMORY = { status: 1, stdout: "", stderr: "fatal error: runtime: cannot allocate memory\n" };

// The gate's real move to Todo (specGate wraps it in retryingMove), over a spawn that fails every call.
test("the gate's move to Todo whose read runs out of memory on every call costs five calls, not 25", () => {
  const calls = [];
  const waits = [];
  const spawn = (command, args) => (calls.push([command, ...args]), NO_MEMORY);
  const seam = { spawn, pause: (milliseconds) => waits.push(milliseconds) };

  assert.throws(() => retryingMove(() => toTodo("o/r", 5, seam), { pause: () => {} }), /cannot allocate memory/u);
  assert.equal(calls.length, 5);
  assert.deepEqual(waits, []);
});
