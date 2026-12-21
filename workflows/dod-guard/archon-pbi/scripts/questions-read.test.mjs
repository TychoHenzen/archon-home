import assert from "node:assert/strict";
import { test } from "node:test";
import { processRunner } from "./discoveries.mjs";
import { readIssue } from "./questions.mjs";

const PAUSES = [2000, 8000, 30000, 60000];
const NO_MEMORY = { status: 1, stdout: "", stderr: "fatal error: runtime: cannot allocate memory\n" };
const ISSUE = {
  status: 0,
  stdout: JSON.stringify({ title: "Totals", body: "the body", labels: [{ name: "spec" }] }),
  stderr: "",
};
const COMMENTS = { status: 0, stdout: "[[]]", stderr: "" };

// The gate's own read of the issue, through the shared runner over a spawn that gives `replies` in order.
function readThrough(...replies) {
  const calls = [];
  const waits = [];
  const spawn = (command, args) => {
    calls.push([command, ...args]);
    return replies[calls.length - 1];
  };
  const run = processRunner({ spawn, pauses: PAUSES, pause: (ms) => waits.push(ms) });
  return { calls, waits, read: () => readIssue("o/r", 5, run) };
}

test("E1: the gate's read of the issue that ran out of memory once goes on with the real issue", () => {
  const { calls, waits, read } = readThrough(NO_MEMORY, ISSUE, COMMENTS);

  assert.deepEqual(read(), { title: "Totals", body: "the body", labels: ["spec"], comments: [] });
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [2000]);
});

test("E3: the gate's read that ran out of memory on all five tries names the shortage", () => {
  const { calls, waits, read } = readThrough(NO_MEMORY, NO_MEMORY, NO_MEMORY, NO_MEMORY, NO_MEMORY);

  assert.throws(read, { message: "reading #5 failed: fatal error: runtime: cannot allocate memory" });
  assert.equal(calls.length, 5);
  assert.deepEqual(waits, PAUSES);
});

test("a read the gate makes that will not pass fails on the first try with gh's own message", () => {
  const notFound = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" };
  const { calls, waits, read } = readThrough(notFound, ISSUE);

  assert.throws(read, /reading #5 failed: gh: Not Found \(HTTP 404\)/u);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});
