import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { exec, RanOut } from "./tdd-gates.mjs";

const GATE = fileURLToPath(new URL("./testing/slow-gate.mjs", import.meta.url));
const MINUTE = 60 * 1000;
// The real Windows Job Object starts a shell and two Node processes under CI load.
// Allow startup, while still forcing the intentionally hour-long gate to time out.
const HANG_LIMIT_MS = 30_000;
const QUICK_LIMIT_MS = 5 * MINUTE;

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

const viaShell = (args) =>
  process.platform === "win32"
    ? ["cmd", ["/c", "node", ...args]]
    : ["sh", ["-c", 'node "$@"; true', "sh", ...args]];

test(
  "E1: a command and helper stop at the test deadline, then the step retries and completes",
  { skip: process.platform !== "win32" },
  (t) => {
    const repo = scratch(t, "tdd-exec-");
    const pidFile = join(repo, "descendant.pid");
    const hang = viaShell([GATE, "unit-tests", String(60 * MINUTE), "0", pidFile]);
    const stopped = thrown(() => exec(repo, hang, HANG_LIMIT_MS));
    assert.ok(stopped instanceof RanOut, `exec threw ${stopped}`);
    assert.match(stopped.message, /^active workflow node: cmd \/c node/u);
    assert.match(stopped.message, /ran out of time after 30 seconds and was stopped\./u);
    assert.match(stopped.message, /Its last output: unit-tests started$/u);
    const descendant = Number(readFileSync(pidFile, "utf8"));
    t.after(() => {
      if (alive(descendant)) process.kill(descendant);
    });
    assert.equal(alive(descendant), false, "the process the command started ended with it");
    const quick = exec(repo, ["node", ["-e", "console.log('check complete')"]], QUICK_LIMIT_MS);
    assert.deepEqual([quick.ok, quick.output.trim()], [true, "check complete"]);
    const failing = exec(repo, ["node", [GATE, "unit-tests", "0", "3"]], QUICK_LIMIT_MS);
    assert.deepEqual([failing.ok, failing.output.trim()], [false, "unit-tests started\nunit-tests finished"]);
    assert.throws(() => exec(repo, hang, undefined), /needs a limit above 0/u);
  },
);

test(
  "E2: two helpers stop at the shared 512 MiB limit, retry succeeds, and another provider stays alive",
  { skip: process.platform !== "win32" },
  (t) => {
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
      "@echo off",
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
    assert.match(
      stopped.message,
      /^active workflow node: cmd \/c .* reached its 512 MiB shared command memory limit/u,
    );
    const helperPids = ["helper-a.pid", "helper-b.pid"]
      .map((file) => join(repo, file))
      .filter((file) => existsSync(file))
      .map((file) => Number(readFileSync(file, "utf8")));
    assert.equal(helperPids.length, 2, "both memory helpers started");
    assert.deepEqual(helperPids.map(alive), [false, false], "both helpers ended with the command");
    assert.equal(alive(provider.pid), true, "the concurrent workflow's provider stayed alive");
    const retry = exec(
      repo,
      ["node", ["-e", "console.log('check complete')"]],
      QUICK_LIMIT_MS,
      { memoryLimitMb: 512 },
    );
    assert.deepEqual([retry.ok, retry.output.trim()], [true, "check complete"]);
  },
);
