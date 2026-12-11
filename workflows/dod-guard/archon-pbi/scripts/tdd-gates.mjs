// How the spec build's check runs a repository's commands: the formatter, the
// CI gates, and the tester's build and test runs (tdd.mjs says what the build
// is and holds the profiles). Every command has a time limit of its own, so a
// command that hangs ends as a judged try with its last output, instead of
// running until Archon ends the whole check and fails the run.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { tail } from "./tdd-checks.mjs";

export const godot = () => process.env.GODOT || undefined;

const plural = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;

// "30 minutes", or "2 seconds" for a limit under a minute.
export const spanOf = (ms) => (ms >= 60_000 ? plural(Math.round(ms / 60_000), "minute") : plural(Math.round(ms / 1000), "second"));

// A command as its verdicts name it: the program and its first two arguments,
// such as "dotnet test UnitTests/WriteOff.UnitTests.csproj".
export const nameOf = ([program, args]) => `${program} ${args.slice(0, 2).join(" ")}`;

// Why a check stopped a command that ran past its limit, with the end of its
// output, where dotnet and Godot say what they were doing.
export const ranOutOfTime = (command, limit, output) =>
  `${nameOf(command)} ran out of time after ${spanOf(limit)} and was stopped. Its last output: ${tail(output) || "none"}`;

// One profile command, `[program, args]`, run in `repo` and judged by its exit
// code alone. `ranOut` is empty, or says why the command was stopped at
// `limit` milliseconds.
// ASSUMPTION: spawnSync's timeout ends the command's own process, and on
// Windows it returns at the limit even when a descendant still holds the
// output pipe (checked with a child that started a hanging grandchild), so a
// hung test host cannot keep the check waiting.
export function exec(repo, command, limit) {
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error(`${nameOf(command)} needs a time limit above 0, not ${limit}`);
  }
  const [program, args] = command;
  const result = spawnSync(program === "node" ? process.execPath : program, args, {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 1 << 26,
    timeout: limit,
  });
  const timedOut = result.error?.code === "ETIMEDOUT";
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error && !timedOut ? result.error.message : ""}`;
  return { ok: result.status === 0, output, ranOut: timedOut ? ranOutOfTime(command, limit, output) : "" };
}

// Formats, then runs CI's required jobs in order, each within the profile's
// limit. Returns the first failure, or "". `run` is exec, replaceable so a
// test can say how long a command takes without waiting for it.
export function gatesFail(repo, profile, run = exec) {
  for (const command of [profile.format, ...profile.gates(godot())]) {
    const result = run(repo, command, profile.limit);
    if (result.ranOut) {
      return result.ranOut;
    }
    if (!result.ok) {
      return `${nameOf(command)} failed: ${tail(result.output)}`;
    }
  }
  return "";
}
