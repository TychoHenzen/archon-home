import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { executeCommand, OUTPUT_LIMIT, runCommand } from "./execute.mjs";
import { outputPath, queuePath, ranPath, readJson } from "./run-files.mjs";

const allowed = "gh pr view 7 --json state";
const repository = "o/r";

test("follow-ups use a fixed repository and argument list without a shell", () => {
  const spawn = (file, args) => {
    assert.match(file, /gh(?:\.exe)?$/u);
    assert.deepEqual(args, ["pr", "view", "7", "--json", "state", "--repo", repository]);
    return { status: 0, stdout: "MERGED" };
  };
  assert.equal(runCommand(allowed, { cwd: ".", repository, spawn }).output, "MERGED");
  for (const command of [allowed + "; echo extra", allowed + " --repo other/project", "bash", "echo 1"]) {
    assert.match(runCommand(command, { repository, spawn: assert.fail }).ran.error, /Unapproved/);
  }
});

test("a command that outlasts its time limit is recorded as timed out", () => {
  const spawn = () => ({ error: Object.assign(new Error("spawnSync bash ETIMEDOUT"), { code: "ETIMEDOUT" }), status: null, stdout: "partial", stderr: "" });
  const { output, ran } = runCommand(allowed, { cwd: ".", repository, spawn });
  assert.equal(ran.timedOut, true);
  assert.equal(ran.exit, null);
  assert.equal(output, "partial");
});

test("a command that cannot start is recorded with its error", () => {
  const spawn = () => ({ error: Object.assign(new Error("spawnSync bash ENOENT"), { code: "ENOENT" }), status: null, stdout: null, stderr: null });
  const { ran } = runCommand(allowed, { cwd: ".", repository, spawn });
  assert.match(ran.error, /ENOENT/u);
});

test("output past the limit is cut, and ran.json says so", () => {
  const spawn = () => ({ status: 0, stdout: "a".repeat(OUTPUT_LIMIT + 5), stderr: "" });
  const { output, ran } = runCommand(allowed, { cwd: ".", repository, spawn });
  assert.equal(output.length, OUTPUT_LIMIT);
  assert.deepEqual([ran.truncated, ran.bytes], [true, OUTPUT_LIMIT + 5]);
});

test("execute runs every follow-up's command and writes an output file and ran.json", (t) => {
  const dir = scratch(t);
  writeFileSync(queuePath(dir), `${JSON.stringify({ repository, followUps: [{ issue: 121, command: allowed }, { issue: 130, command: "exit 2" }] })}\n`);
  const said = JSON.parse(executeCommand({ dir, cwd: dir, spawn: () => ({ status: 0, stdout: "MERGED" }) }));
  assert.deepEqual(said, { count: 2, failed: 1 });
  assert.equal(readFileSync(outputPath(dir, 121), "utf8"), "MERGED");
  assert.equal(existsSync(outputPath(dir, 130)), true);
  assert.deepEqual(Object.keys(readJson(ranPath(dir))), ["121", "130"]);
});

test("daily review collection runs the pack's own preview only for archon-home", () => {
  const command = "node workflows/dod-guard/archon-daily-review/scripts/review.mjs collect";
  const spawn = (file, args) => {
    assert.equal(file, process.execPath);
    assert.deepEqual(args.slice(1), ["collect", "--pick-only=true", "--dir=sample"]);
    return { status: 0, stdout: '{"state":"busy"}' };
  };
  assert.equal(runCommand(command, { dir: "sample", repository: "TychoHenzen/archon-home", spawn }).ran.exit, 0);
  assert.match(runCommand(command, { repository: "other/project", spawn: assert.fail }).ran.error, /Unapproved/);
});
