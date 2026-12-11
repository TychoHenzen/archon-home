// The spec build's check gives every command a time limit of its own, so a
// check whose gates take longer than the old 20 minutes in all still ends in
// a verdict, and a gate that hangs ends as a failed try with its output.
//
// Only one test below runs a real process: the one that shows exec stops a
// command at its limit. The tests of a whole check (checkCommand) are in
// tdd-cli.test.mjs, and hand it a runner that answers at once, so none of them
// waits on a clock or on how long node takes to start on a busy machine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { exec, gatesFail, spanOf } from "./tdd-gates.mjs";
import { GATE_LIMIT_MS, PROFILES } from "./tdd.mjs";

const WRITE_OFF = PROFILES["TychoHenzen/write-off"];
const GATE = fileURLToPath(new URL("./testing/slow-gate.mjs", import.meta.url));
const PACK = fileURLToPath(new URL("../../", import.meta.url));
const OLD_NODE_LIMIT_MS = 20 * 60 * 1000;
const MINUTE = 60 * 1000;
// The limit of the hung command in the exec test: far longer than node takes
// to start and print "started" on a machine under load, and the shortest wait
// that keeps the whole file under two minutes.
const HANG_LIMIT_MS = MINUTE;
// The limit of the quick command in the exec test, which does not test the
// limit: it only has to outlast the command on a busy machine.
const QUICK_LIMIT_MS = 5 * MINUTE;

// What each of write-off's commands takes on a busy machine, in minutes
// (the issue's example: 8, 14 and 3 for the three gates). The fake `run`
// stops a command that takes longer than the limit it is given, as exec does.
const TAKES = new Map([
  ["format", 1],
  ["build", 8],
  ["test", 14],
  ["node", 3],
]);
const taking = (repo, [program, args], limit) => {
  const minutes = TAKES.get(program === "dotnet" ? args[0] : program);
  return minutes * MINUTE > limit ? { ok: false, output: "", ranOut: "stopped" } : { ok: true, output: "", ranOut: "" };
};

test("E1: gates that take 25 minutes in all, each within its own limit, all pass", () => {
  const gates = [WRITE_OFF.format, ...WRITE_OFF.gates()];
  const total = gates.reduce((sum, [program, args]) => sum + TAKES.get(program === "dotnet" ? args[0] : program), 0);
  assert.ok(total * MINUTE > OLD_NODE_LIMIT_MS, `${total} minutes is past the old 20-minute limit`);
  assert.equal(gatesFail("unused", WRITE_OFF, taking), "");
});

test("E1: the check's node outlasts every command it can run, and the old 20 minutes", () => {
  const text = readFileSync(join(PACK, "archon-pbi-tdd-example/pbi-tdd-example.yaml"), "utf8").replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === "- id: check");
  const node = lines.slice(start + 1).join("\n").split(/\n\s*- id: /u)[0];
  const limit = Number(/\n\s+timeout: (\d+)\n/u.exec(node)?.[1]);
  // The most commands one check runs: the formatter and the gates for the
  // implementer and the refactorer, and the build, the two test runs and the
  // smoke run for the tester.
  const commands = Math.max(1 + WRITE_OFF.gates().length, 4);
  assert.ok(limit > OLD_NODE_LIMIT_MS, `the check node's limit, ${limit} ms, is not past the old 20 minutes`);
  assert.ok(limit > commands * WRITE_OFF.limit, `the check node's limit, ${limit} ms, does not clear ${commands} commands of ${WRITE_OFF.limit} ms`);
  assert.equal(WRITE_OFF.limit, GATE_LIMIT_MS);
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
    return { ok: true, output: "", ranOut: "" };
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

// The one test that runs real processes. The hung command never exits on its
// own, since it waits an hour against a limit of a minute, so only the limit
// ends it.
test("exec stops a command at its limit and keeps what it printed, and refuses to run with no limit", (t) => {
  const repo = scratch(t, "tdd-exec-");
  const hang = ["node", [GATE, "unit-tests", String(60 * MINUTE)]];
  const stopped = exec(repo, hang, HANG_LIMIT_MS);
  assert.equal(stopped.ok, false);
  assert.match(stopped.ranOut, /^node .*slow-gate\.mjs unit-tests ran out of time after 1 minute and was stopped\. Its last output: unit-tests started$/u);
  const quick = exec(repo, ["node", [GATE, "unit-tests", "0"]], QUICK_LIMIT_MS);
  assert.deepEqual([quick.ok, quick.ranOut, quick.output.trim()], [true, "", "unit-tests started\nunit-tests finished"]);
  assert.throws(() => exec(repo, hang, undefined), /needs a time limit above 0/u);
});
