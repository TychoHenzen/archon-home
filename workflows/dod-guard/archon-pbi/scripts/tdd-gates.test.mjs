// The spec build's check gives every command a time limit of its own, so a
// check whose gates take longer than the old 20 minutes in all still ends in
// a verdict, and a gate that hangs ends as a failed try with its output.
//
// Only one test below runs a real process: the one that shows exec ends a
// command and everything it started at its limit. The tests of a whole check
// (checkCommand) are in tdd-cli.test.mjs, and hand it a runner that answers at
// once, so none of them waits on a clock or on how long node takes to start
// on a busy machine.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { exec, gatesFail, RanOut, spanOf } from "./tdd-gates.mjs";
import { GATE_LIMIT_MS, PROFILES } from "./tdd.mjs";

const WRITE_OFF = PROFILES["TychoHenzen/write-off"];
const GATE = fileURLToPath(new URL("./testing/slow-gate.mjs", import.meta.url));
const OLD_NODE_LIMIT_MS = 20 * 60 * 1000;
const MINUTE = 60 * 1000;
// The issue's five-second test limit for a command that keeps printing.
const HANG_LIMIT_MS = 5_000;
// The limit of the quick command in the exec test, which does not test the
// limit: it only has to outlast the command on a busy machine.
const QUICK_LIMIT_MS = 5 * MINUTE;

// What each of write-off's commands takes on a busy machine, in minutes
// (the issue's example: 8, 14 and 3 for the three gates). The fake `run`
// ends a command that takes longer than the limit it is given, as exec does.
const TAKES = new Map([
  ["format", 1],
  ["build", 8],
  ["test", 14],
  ["node", 3],
]);
const taking = (repo, [program, args], limit) => {
  const minutes = TAKES.get(program === "dotnet" ? args[0] : program);
  if (minutes * MINUTE > limit) {
    throw new RanOut("stopped");
  }
  return { ok: true, output: "" };
};

test("E1: gates that take 25 minutes in all, each within its own limit, all pass", () => {
  const gates = [WRITE_OFF.format, ...WRITE_OFF.gates()];
  const total = gates.reduce((sum, [program, args]) => sum + TAKES.get(program === "dotnet" ? args[0] : program), 0);
  assert.ok(total * MINUTE > OLD_NODE_LIMIT_MS, `${total} minutes is past the old 20-minute limit`);
  assert.equal(gatesFail("unused", WRITE_OFF, taking), "");
  assert.equal(WRITE_OFF.limit, GATE_LIMIT_MS);
});

test("E2: a gate that runs past its limit throws RanOut, and the gates after it do not run", () => {
  const ran = [];
  const recording = (repo, command, limit) => {
    ran.push(command[1][0]);
    return taking(repo, command, limit);
  };
  const slow = { ...WRITE_OFF, limit: 5 * MINUTE };
  assert.throws(() => gatesFail("unused", slow, recording), new RanOut("stopped"));
  assert.deepEqual(ran, ["format", "build"], "the 8-minute build runs past 5 minutes");
});

test("Keeps: the check runs the formatter and the same gates CI requires, in order, each with the limit", (t) => {
  const godot = process.env.GODOT;
  process.env.GODOT = "godot-console";
  t.after(() => {
    if (godot === undefined) {
      delete process.env.GODOT;
    } else {
      process.env.GODOT = godot;
    }
  });
  const ran = [];
  const recording = (repo, command, limit) => {
    ran.push([command, limit]);
    return { ok: true, output: "" };
  };
  assert.equal(gatesFail("unused", WRITE_OFF, recording), "");
  assert.deepEqual(ran, [
    [["dotnet", ["format", "WriteOff.sln", "--exclude", "addons/"]], GATE_LIMIT_MS],
    [["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-warnaserror", "-nologo", "-v:q"]], GATE_LIMIT_MS],
    [["dotnet", ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "-nologo", "-p:CollectCoverage=true"]], GATE_LIMIT_MS],
    [["node", ["tools/godot-smoke/smoke.mjs", "--godot=godot-console", "--copy-sidecars"]], GATE_LIMIT_MS],
  ]);
});

test("a limit reads as minutes, or as seconds under a minute", () => {
  assert.deepEqual([GATE_LIMIT_MS, 60_000, 2000, 1000].map(spanOf), ["30 minutes", "1 minute", "2 seconds", "1 second"]);
});

const thrown = (call) => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return assert.fail("the call did not throw");
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A command that runs `node args` through a shell, as `dotnet test` runs its
// test host. The shell is not a node process, so nothing but the check's own
// end of the whole tree stops what the command started.
const viaShell = (args) =>
  process.platform === "win32" ? ["cmd", ["/c", "node", ...args]] : ["sh", ["-c", 'node "$@"; true', "sh", ...args]];

// The one test that runs real processes. The hung command never exits on its
// own, since it waits an hour against a limit of a minute, so only the limit
// ends it. It starts a process of its own first, which has to end with it.
test("E1: a command and helper stop at five seconds, then the step retries and completes", { skip: process.platform !== "win32" }, (t) => {
  const repo = scratch(t, "tdd-exec-");
  const pidFile = join(repo, "descendant.pid");
  const hang = viaShell([GATE, "unit-tests", String(60 * MINUTE), "0", pidFile]);
  const stopped = thrown(() => exec(repo, hang, HANG_LIMIT_MS));
  assert.ok(stopped instanceof RanOut, `exec threw ${stopped}`);
  assert.match(stopped.message, /^active workflow node: (cmd \/c node|sh -c .*) ran out of time after 5 seconds and was stopped\. Its last output: unit-tests started$/u);
  const descendant = Number(readFileSync(pidFile, "utf8"));
  t.after(() => {
    if (alive(descendant)) {
      process.kill(descendant);
    }
  });
  assert.equal(alive(descendant), false, "the process the command started ended with it");
  const quick = exec(repo, ["node", ["-e", "console.log('check complete')"]], QUICK_LIMIT_MS);
  assert.deepEqual([quick.ok, quick.output.trim()], [true, "check complete"]);
  const failing = exec(repo, ["node", [GATE, "unit-tests", "0", "3"]], QUICK_LIMIT_MS);
  assert.deepEqual([failing.ok, failing.output.trim()], [false, "unit-tests started\nunit-tests finished"]);
  assert.throws(() => exec(repo, hang, undefined), /needs a limit above 0/u);
});

test("E2: two helpers stop at the shared 512 MiB limit, retry succeeds, and another provider stays alive", { skip: process.platform !== "win32" }, (t) => {
  const repo = scratch(t, "tdd-memory-");
  const helper = join(repo, "memory-helper.mjs");
  const commandFile = join(repo, "memory-command.cmd");
  writeFileSync(helper, [
    'import { writeFileSync } from "node:fs";',
    'writeFileSync(process.argv[2], String(process.pid));',
    "const memory = Buffer.alloc(320 * 1024 * 1024, 1);",
    "setInterval(() => memory[0]++, 1000);",
  ].join("\n"));
  writeFileSync(commandFile, [
    '@echo off',
    'start "" /b node "%~dp0memory-helper.mjs" "%~dp0helper-a.pid"',
    'start "" /b node "%~dp0memory-helper.mjs" "%~dp0helper-b.pid"',
    "ping -n 60 127.0.0.1 >nul",
    "",
  ].join("\r\n"));
  const provider = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  t.after(() => provider.kill());
  const command = ["cmd", ["/c", commandFile]];
  const stopped = thrown(() => exec(repo, command, 20 * 1000, { memoryLimitMb: 512 }));
  assert.ok(stopped instanceof RanOut, `exec threw ${stopped}`);
  assert.match(stopped.message, /^active workflow node: cmd \/c .* reached its 512 MiB shared command memory limit/u);
  const helperPids = ["helper-a.pid", "helper-b.pid"]
    .map((file) => join(repo, file))
    .filter((file) => existsSync(file))
    .map((file) => Number(readFileSync(file, "utf8")));
  assert.equal(helperPids.length, 2, "both memory helpers started");
  assert.deepEqual(helperPids.map(alive), [false, false], "both helpers ended with the command");
  assert.equal(alive(provider.pid), true, "the concurrent workflow's provider stayed alive");
  const retry = exec(repo, ["node", ["-e", "console.log('check complete')"]], QUICK_LIMIT_MS, { memoryLimitMb: 512 });
  assert.deepEqual([retry.ok, retry.output.trim()], [true, "check complete"]);
});
