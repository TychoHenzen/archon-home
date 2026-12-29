// How the spec build's check runs a repository's commands: the formatter, the
// CI gates, and the tester's build and test runs (tdd.mjs says what the build
// is and holds the profiles). Every command has a time limit of its own, so a
// command that hangs ends as a judged try with its last output, instead of
// running until Archon ends the whole check and fails the run.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { tail } from "./tdd-checks.mjs";

export const godot = () => process.env.GODOT || undefined;

const SUPERVISOR = fileURLToPath(new URL("./run-limited.mjs", import.meta.url));
// How long past its limit the supervisor gets to report before exec gives up.
const REPORT_MS = 60_000;

const plural = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;

// "30 minutes", or "2 seconds" for a limit under a minute.
export const spanOf = (ms) =>
  ms >= 60_000
    ? plural(Math.round(ms / 60_000), "minute")
    : plural(Math.round(ms / 1000), "second");

// A command as its verdicts name it: the program and its first two
// arguments, such as "dotnet test UnitTests/WriteOff.UnitTests.csproj".
export const nameOf = ([program, args]) =>
  `${program} ${args.slice(0, 2).join(" ")}`;

// Why a check stopped a command that ran past its limit, with the end of its
// output, where dotnet and Godot say what they were doing.
export const ranOutOfTime = (command, limit, output, step = "") =>
  `${step ? `${step}: ` : ""}${nameOf(command)} ran out of time after ${spanOf(limit)} and was ` +
  `stopped. Its last output: ${tail(output) || "none"}`;
export const ranOutOfMemory = (command, limit, output, step = "") =>
  `${step ? `${step}: ` : ""}${nameOf(command)} reached its ${limit} MiB shared command memory limit and was ` +
  `stopped. Its last output: ${tail(output) || "none"}`;

// A command that ran past its limit. It is thrown, so no caller can miss it:
// the check ends the turn as wrong with its message (judged, in tdd-cli.mjs),
// and nothing runs after a hung command.
export class RanOut extends Error {
  name = "RanOut";
}

// The supervisor's report on `command` run in `repo` for at most `limit`
// milliseconds, under the host's shared command memory limit. The supervisor
// (run-limited.mjs) ends a command that outlives its limit together with every
// process the command started, which spawnSync's own timeout does not.
// ASSUMPTION: a supervisor that has not reported a minute past the limit is
// stuck itself, so its command counts as timed out.
function supervised(repo, [program, args], limit, memoryLimitMb) {
  const real = program === "node" ? process.execPath : program;
  const options = {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 1 << 28,
    timeout: limit + REPORT_MS,
  };
  const started = spawnSync(
    process.execPath,
    [SUPERVISOR, String(limit), real, ...args],
    {
      ...options,
      env: memoryLimitMb === undefined
        ? process.env
        : { ...process.env, ARCHON_COMMAND_MEMORY_LIMIT_MB: String(memoryLimitMb) },
    },
  );
  if (started.error?.code === "ETIMEDOUT") {
    return { timedOut: true, stdout: "", stderr: "", error: "" };
  }
  if (started.status !== 0) {
    const why = started.error?.message ?? started.stderr;
    throw new Error(`${program} could not be run: ${why}`);
  }
  return JSON.parse(started.stdout);
}

// One profile command, `[program, args]`, run in `repo` and judged by its exit
// code alone. A command still running at `limit` milliseconds is ended with
// every process it started, and throws RanOut.
export function exec(repo, command, limit, { memoryLimitMb } = {}) {
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error(`${nameOf(command)} needs a limit above 0, not ${limit}`);
  }
  const said = supervised(repo, command, limit, memoryLimitMb);
  const output = `${said.stdout}${said.stderr}${said.error}`;
  if (said.timedOut) {
    throw new RanOut(ranOutOfTime(command, limit, output, said.step));
  }
  if (said.memoryLimited) {
    throw new RanOut(ranOutOfMemory(command, said.memoryLimitMb, output, said.step));
  }
  return { ok: said.status === 0, output };
}

// Formats, then runs CI's required jobs in order, each within the profile's
// limit. Returns the first failure, or "". `run` is exec, replaceable so a
// test can say how long a command takes without waiting for it.
export function gatesFail(repo, profile, run = exec) {
  for (const command of [profile.format, ...profile.gates(godot())]) {
    const result = run(repo, command, profile.limit);
    if (!result.ok) {
      return `${nameOf(command)} failed: ${tail(result.output)}`;
    }
  }
  return "";
}
