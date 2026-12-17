import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { executeCommand, OUTPUT_LIMIT, runCommand } from "./execute.mjs";
import { outputPath, queuePath, ranPath, readJson } from "./run-files.mjs";

test("runCommand runs the command in bash in the given folder and keeps what it printed", (t) => {
  const cwd = scratch(t);
  const { output, ran } = runCommand("pwd && echo working runs: 6", { cwd });
  assert.match(output, /working runs: 6/u);
  assert.equal(ran.exit, 0);
  assert.deepEqual([ran.timedOut, ran.error, ran.truncated], [false, "", false]);
});

test("a command that exits non-zero keeps its output, and stderr is marked", (t) => {
  const { output, ran } = runCommand("echo pick timeouts: 2; echo broke >&2; exit 3", { cwd: scratch(t) });
  assert.equal(ran.exit, 3);
  assert.equal(output, "pick timeouts: 2\n\n[stderr]\nbroke\n");
});

test("a command that outlasts its time limit is recorded as timed out", () => {
  const spawn = () => ({ error: Object.assign(new Error("spawnSync bash ETIMEDOUT"), { code: "ETIMEDOUT" }), status: null, stdout: "partial", stderr: "" });
  const { output, ran } = runCommand("sleep 999", { cwd: ".", spawn });
  assert.equal(ran.timedOut, true);
  assert.equal(ran.exit, null);
  assert.equal(output, "partial");
});

test("a command that cannot start is recorded with its error", () => {
  const spawn = () => ({ error: Object.assign(new Error("spawnSync bash ENOENT"), { code: "ENOENT" }), status: null, stdout: null, stderr: null });
  const { ran } = runCommand("x", { cwd: ".", spawn });
  assert.match(ran.error, /ENOENT/u);
});

test("output past the limit is cut, and ran.json says so", () => {
  const spawn = () => ({ status: 0, stdout: "a".repeat(OUTPUT_LIMIT + 5), stderr: "" });
  const { output, ran } = runCommand("x", { cwd: ".", spawn });
  assert.equal(output.length, OUTPUT_LIMIT);
  assert.deepEqual([ran.truncated, ran.bytes], [true, OUTPUT_LIMIT + 5]);
});

test("execute runs every follow-up's command and writes an output file and ran.json", (t) => {
  const dir = scratch(t);
  writeFileSync(queuePath(dir), `${JSON.stringify({ followUps: [{ issue: 121, command: "echo six working runs" }, { issue: 130, command: "exit 2" }] })}\n`);
  const said = JSON.parse(executeCommand({ dir, cwd: dir }));
  assert.deepEqual(said, { count: 2, failed: 1 });
  assert.equal(readFileSync(outputPath(dir, 121), "utf8"), "six working runs\n");
  assert.equal(existsSync(outputPath(dir, 130)), true);
  assert.deepEqual(Object.keys(readJson(ranPath(dir))), ["121", "130"]);
});
