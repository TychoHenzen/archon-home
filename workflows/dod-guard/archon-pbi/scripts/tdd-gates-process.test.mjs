import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { exec, RanOut } from "./tdd-gates.mjs";
import { alive, thrown } from "./testing/tdd-process.mjs";
import { memoryGateTest } from "./testing/tdd-gates-memory-process.mjs";

const GATE = fileURLToPath(new URL("./testing/slow-gate.mjs", import.meta.url));
const MINUTE = 60 * 1000;
const STARTUP_DELAY_MS = 7_000;
// The real Windows Job Object starts a shell and two Node processes under CI load.
// Allow startup, while still forcing the intentionally hour-long gate to time out.
const HANG_LIMIT_MS = 30_000;
const OLD_HANG_LIMIT_MS = 5_000;
const QUICK_LIMIT_MS = 5 * MINUTE;

const viaShell = (args) =>
  process.platform === "win32"
    ? ["cmd", ["/c", "node", ...args]]
    : ["sh", ["-c", 'node "$@"; true', "sh", ...args]];

const afterStartupDelay = (args) => {
  const delayedStart = [
    "-e",
    [
      "const { spawnSync } = require('node:child_process');",
      "const [gate, delay, ...args] = process.argv.slice(1);",
      "setTimeout(() => {",
      "const result = spawnSync(process.execPath, [gate, ...args], { stdio: 'inherit' });",
      "process.exit(result.status ?? 1);",
      "}, Number(delay));",
    ].join(" "),
    GATE,
    String(STARTUP_DELAY_MS),
    ...args,
  ];
  return viaShell(delayedStart);
};

test(
  "E1: a command and helper stop at the test deadline, then the step retries and completes",
  { skip: process.platform !== "win32" },
  (t) => {
    const repo = scratch(t, "tdd-exec-");
    const pidFile = join(repo, "descendant.pid");
    const hangArgs = ["unit-tests", String(60 * MINUTE), "0", pidFile];
    const oldLimitStopped = thrown(() =>
      exec(repo, afterStartupDelay(hangArgs), OLD_HANG_LIMIT_MS),
    );
    assert.ok(oldLimitStopped instanceof RanOut, `exec threw ${oldLimitStopped}`);
    assert.match(oldLimitStopped.message, /ran out of time after 5 seconds and was stopped\./u);
    assert.match(oldLimitStopped.message, /Its last output: none$/u);

    const hang = afterStartupDelay(hangArgs);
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
  memoryGateTest,
);
