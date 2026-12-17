// The worker's execute node: runs each due follow-up's command in the
// worker's worktree, which is detached at the default branch, so the command
// reads the merged fix and its own scripts as they are there. The judging
// session reads what each command printed from a file of its own.
//
// ASSUMPTION: a follow-up's command is a line the owner or a queue wrote on an
// issue of the repository's Project, the way a build runs a Measured line's
// command, so it runs as written, in bash, with nothing cleaned from it.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { outputPath, queuePath, ranPath, readJson, writeJson } from "./run-files.mjs";

// ASSUMPTION: the command is one that reads GitHub or a log, as #121's does, so
// five minutes is ample, and a command that outlasts it prints nothing a
// verdict could rest on. Its output is kept up to a megabyte, far more than
// the judging session reads.
export const COMMAND_MS = 5 * 60_000;
export const OUTPUT_LIMIT = 1_000_000;

// Runs `command` in bash in `cwd`. `spawn` is the tests' seam.
export function runCommand(command, { cwd, timeoutMs = COMMAND_MS, spawn = spawnSync } = {}) {
  const result = spawn("bash", ["-c", command], {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const timedOut = result.error?.code === "ETIMEDOUT";
  const error = result.error && !timedOut ? String(result.error.message ?? result.error) : "";
  const stdout = String(result.stdout ?? "");
  const stderr = String(result.stderr ?? "");
  const text = stderr.trim() === "" ? stdout : `${stdout}\n[stderr]\n${stderr}`;
  const exit = Number.isInteger(result.status) ? result.status : null;
  const truncated = text.length > OUTPUT_LIMIT;
  return {
    output: truncated ? text.slice(0, OUTPUT_LIMIT) : text,
    ran: { exit, timedOut, error, truncated, bytes: text.length },
  };
}

// Runs every command queue.json lists, one after another, and writes each
// one's output to output-<issue>.txt and the outcomes to ran.json. A command
// that exits non-zero is no failure of the run: a check script exits 1 when
// the bound is missed, and its output is what the session judges.
export function executeCommand({ dir, cwd = process.cwd(), spawn = spawnSync, timeoutMs = COMMAND_MS }) {
  const queue = readJson(queuePath(dir));
  const ran = {};
  for (const { issue, command } of queue.followUps) {
    const done = runCommand(command, { cwd, timeoutMs, spawn });
    writeFileSync(outputPath(dir, issue), done.output);
    ran[issue] = done.ran;
  }
  writeJson(ranPath(dir), ran);
  const outcomes = Object.values(ran);
  const failed = outcomes.filter(({ exit, timedOut, error }) => exit !== 0 || timedOut || error !== "").length;
  return JSON.stringify({ count: outcomes.length, failed });
}
