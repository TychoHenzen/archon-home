// Runs one command under the workflow time and shared-memory limits. Each
// command and its helpers live in a Windows Job Object, so stopping a gate
// also stops its test host or Godot process.
//
// Usage: node run-limited.mjs <limit-ms> <program> [args...], in the folder
// the command runs in. It prints one JSON line with the command, step, limits,
// output and whether the time or memory limit stopped it.
import { runGuardedProcess } from "../../archon-shared/codex/command-guard.mjs";
import process from "node:process";

const [limit, program, ...args] = process.argv.slice(2);
// The most output kept of each stream, the end of it, as the check's own
// reader keeps only the end.
const KEPT = 1 << 26;
const output = { stdout: "", stderr: "" };
let status = null;
let error = "";
let timedOut = false;
let memoryLimited = false;
let printed = false;

function finish() {
  if (printed) {
    return;
  }
  printed = true;
  const report = JSON.stringify({
    status, timedOut, memoryLimited, error, ...output,
    step: said.step, command: said.command, limitMs: said.limitMs, memoryLimitMb: said.memoryLimitMb,
  });
  process.stdout.write(`${report}\n`, () => process.exit(0));
}

const said = runGuardedProcess(program, args, {
  limitMs: Number(limit),
  cwd: process.cwd(),
  memoryLimitMb: Number(process.env.ARCHON_COMMAND_MEMORY_LIMIT_MB) || undefined,
});
status = said.status;
timedOut = said.timedOut;
memoryLimited = said.memoryLimited;
error = said.error;
output.stdout = said.stdout.slice(-KEPT);
output.stderr = said.stderr.slice(-KEPT);
finish();
