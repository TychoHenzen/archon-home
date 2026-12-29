import { spawnSync } from "node:child_process";
import { RESERVE_MB, headroomMb } from "../scripts/memory.mjs";
import { runWindowsCommand } from "./windows-command-runner.mjs";

const MB = 1024 * 1024;
const DEFAULT_LIMIT_MS = 10 * 60 * 1000;

export function effectiveMemoryLimitMb({ requestedMb, headroom = headroomMb() } = {}) {
  if (Number.isFinite(requestedMb) && requestedMb > 0) return Math.floor(requestedMb);
  if (headroom === null) return null;
  return Math.max(0, Math.floor(headroom - RESERVE_MB));
}

function stepName() {
  const direct = process.env.ARCHON_STEP_NAME ?? process.env.ARCHON_NODE_NAME ?? process.env.ARCHON_NODE_ID;
  if (direct) return direct;
  try {
    const execution = JSON.parse(process.env.ARCHON_NODE_EXECUTION ?? "{}");
    const fromExecution = execution.nodeName ?? execution.node_name ?? execution.nodeId ?? execution.node_id;
    if (fromExecution) return fromExecution;
  } catch {
    // A missing or malformed execution label does not stop guarded commands.
  }
  return process.env.WORKFLOW_ID ? `active node in workflow run ${process.env.WORKFLOW_ID}` : "active workflow node";
}

export function runGuardedCommand(command, {
  cwd = process.cwd(), limitMs = DEFAULT_LIMIT_MS, memoryLimitMb, step = stepName(),
  runner = spawnSync, nativeProgram, nativeArgs,
} = {}) {
  const limitMb = effectiveMemoryLimitMb({ requestedMb: memoryLimitMb });
  validateCommand({ command, limitMs, limitMb });
  const windows = process.platform === "win32";
  const result = windows
    ? runWindowsCommand(command, { cwd, limitMs, limitMb, nativeProgram, nativeArgs }, runner)
    : runner(command, {
      cwd,
      shell: true,
      encoding: "utf8",
      timeout: limitMs,
      maxBuffer: 64 * MB,
    });
  return commandResult(result, { windows, command, step, limitMs, limitMb });
}

function validateCommand({ command, limitMs, limitMb }) {
  if (!isValidCommand(command)) throw new Error("A shell command is required");
  if (!isValidTimeLimit(limitMs)) throw new Error("The command time limit must be above 0");
  validateWindowsMemoryLimit(limitMb);
}

function validateWindowsMemoryLimit(limitMb) {
  if (process.platform !== "win32") return;
  if (limitMb === null || limitMb < 1) {
    throw new Error("Cannot start the command because the host commit reserve leaves no command memory");
  }
}

function isValidCommand(command) {
  return typeof command === "string" && Boolean(command.trim());
}

function isValidTimeLimit(limitMs) {
  return Number.isFinite(limitMs) && limitMs > 0;
}

function commandResult(result, { windows, command, step, limitMs, limitMb }) {
  const timedOut = result.error?.code === "ETIMEDOUT";
  return {
    status: result.status,
    timedOut,
    memoryLimited: result.status === -1073741801 || result.status === 3221225495,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: windows && timedOut ? "" : result.error?.message ?? "",
    step,
    command,
    limitMs,
    memoryLimitMb: limitMb,
  };
}

export { DEFAULT_LIMIT_MS };

export function runGuardedProcess(program, args, options = {}) {
  if (!program || !Array.isArray(args)) throw new Error("A program and argument list are required");
  const command = [program, ...args].join(" ");
  return runGuardedCommand(command, { ...options, nativeProgram: program, nativeArgs: args });
}
