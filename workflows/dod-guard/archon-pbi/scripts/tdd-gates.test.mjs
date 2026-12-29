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
import process from "node:process";
import { test } from "node:test";
import { gatesFail, RanOut, spanOf } from "./tdd-gates.mjs";
import { GATE_LIMIT_MS, PROFILES } from "./tdd.mjs";

const WRITE_OFF = PROFILES["TychoHenzen/write-off"];
const OLD_NODE_LIMIT_MS = 20 * 60 * 1000;
const MINUTE = 60 * 1000;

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

test("Keeps: the check runs the formatter and CI gates in order with its limit", (t) => {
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
    [
      ["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-warnaserror", "-nologo", "-v:q"]],
      GATE_LIMIT_MS,
    ],
    [
      ["dotnet", ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "-nologo",
        "-p:CollectCoverage=true"]],
      GATE_LIMIT_MS,
    ],
    [["node", ["tools/godot-smoke/smoke.mjs", "--godot=godot-console", "--copy-sidecars"]], GATE_LIMIT_MS],
  ]);
});

test("a limit reads as minutes, or as seconds under a minute", () => {
  const limits = [GATE_LIMIT_MS, 60_000, 2000, 1000].map(spanOf);
  assert.deepEqual(limits, ["30 minutes", "1 minute", "2 seconds", "1 second"]);
});
