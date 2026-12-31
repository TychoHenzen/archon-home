import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { exec, RanOut } from "../tdd-gates.mjs";
import { alive, thrown } from "./tdd-process.mjs";

const QUICK_LIMIT_MS = 5 * 60 * 1000;

function writeMemoryFixture(repo) {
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
  return commandFile;
}

export function memoryGateTest(t) {
  const repo = scratch(t, "tdd-memory-");
  const commandFile = writeMemoryFixture(repo);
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
}
