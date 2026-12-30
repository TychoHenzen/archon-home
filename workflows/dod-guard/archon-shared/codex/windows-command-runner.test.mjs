// Fault-inject the real Windows wrapper, but use private Job/Mutex names
// and only a tiny owned child. Never take or lower the live shared job.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runWindowsCommand } from "./windows-command-runner.mjs";

const CHECKS = [
  'Check(AssignProcessToJobObject(shared, info.hProcess), "AssignProcessToJobObject(shared)");',
  'Check(AssignProcessToJobObject(own, info.hProcess), "AssignProcessToJobObject(command)");',
  'Check(ResumeThread(info.hThread) != 0xffffffff, "ResumeThread");',
];
const LABELS = ["shared assignment", "own assignment", "resume"];

function replaceOnce(text, from, to) {
  assert.equal(text.split(from).length, 2, `exact instrumented seam: ${from}`);
  return text.replace(from, to);
}

// The probe observes the exact handle before the production finally closes
// the jobs. The test-only fallback kills a still-suspended child even when
// running against the broken baseline, before it could retain our handles.
function instrument(script, stage) {
  const name = `Local\\Archon.CommandGuard.Test.${randomUUID()}`;
  let edited = script.replaceAll("Local\\Archon.CommandGuard", name);
  assert.ok(!edited.includes('@"Local\\Archon.CommandGuard"'));
  assert.ok(!edited.includes('@"Local\\Archon.CommandGuard.Mutex"'));
  if (stage !== null) {
    edited = replaceOnce(edited, CHECKS[stage],
      `if (Environment.GetEnvironmentVariable("ARCHON_TEST_SETUP_FAILURE") == "yes")
` +
      `        throw new InvalidOperationException("synthetic ${LABELS[stage]} failure");
      ${CHECKS[stage]}`);
  }
  const declaration = "  static extern bool TerminateJobObject(IntPtr job, uint exitCode);";
  edited = replaceOnce(edited, declaration, declaration + `
  [DllImport("kernel32.dll", EntryPoint="TerminateProcess", SetLastError=true)]
  static extern bool FixtureTerminateProcess(IntPtr process, uint exitCode);`);
  const close = "      CloseHandle(info.hThread);";
  return replaceOnce(edited, close, `
      uint observed = WaitForSingleObject(info.hProcess, 0);
      Console.Error.WriteLine("owned-child-state-before-close=" + observed);
      if (observed != 0) {
        FixtureTerminateProcess(info.hProcess, 125);
        Console.Error.WriteLine("fixture-fallback-state=" + WaitForSingleObject(info.hProcess, 5000));
      }
${close}`);
}

function probeSetup(stage) {
  const dir = mkdtempSync(join(tmpdir(), "guard-private-"));
  const marker = join(dir, "unexpectedly-ran");
  const err = join(dir, "stderr.txt");
  const out = join(dir, "stdout.txt");
  const stdout = openSync(out, "w");
  const stderr = openSync(err, "w");
  const child = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran")`;
  let result;
  try {
    result = runWindowsCommand("fixture", {
      cwd: dir, limitMs: 30_000, limitMb: 512,
      nativeProgram: process.execPath, nativeArgs: ["-e", child],
    }, (program, args, options) => spawnSync(program,
      args.map((arg, index) => index === args.length - 1 ? instrument(arg, stage) : arg), {
        ...options,
        stdio: ["ignore", stdout, stderr],
        env: { ...options.env, ARCHON_TEST_SETUP_FAILURE: "yes" },
      }));
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  return { result, marker, stderr: readFileSync(err, "utf8") };
}

for (const stage of CHECKS.keys()) {
  test(`Windows pre-resume failure at ${LABELS[stage]} terminates only its owned child`,
    { skip: process.platform !== "win32" }, () => {
      const probe = probeSetup(stage);
      assert.equal(probe.result.status, 125, probe.stderr);
      assert.match(probe.stderr, new RegExp(`synthetic ${LABELS[stage]} failure`, "u"));
      assert.match(probe.stderr, /owned-child-state-before-close=0(?:\r?\n|$)/u);
      assert.doesNotMatch(probe.stderr, /fixture-fallback-state/u);
      assert.equal(existsSync(probe.marker), false, "the failed setup never ran user code");
    });
}


test("Windows successful private command still runs and exits normally",
  { skip: process.platform !== "win32" }, () => {
    const probe = probeSetup(null);
    assert.equal(probe.result.status, 0, probe.stderr);
    assert.match(probe.stderr, /owned-child-state-before-close=0(?:\r?\n|$)/u);
    assert.doesNotMatch(probe.stderr, /fixture-fallback-state/u);
    assert.equal(existsSync(probe.marker), true);
  });
