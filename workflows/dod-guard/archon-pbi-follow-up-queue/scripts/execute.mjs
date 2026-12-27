// The worker's execute node: runs each due follow-up's command in the
// worker's worktree, which is at the default branch's commit, so the command
// reads the merged fix and its own scripts as they are there. The judging
// session reads what each command printed from a file of its own.
//
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

const DAILY = "node workflows/dod-guard/archon-daily-review/scripts/review.mjs collect";
const review = fileURLToPath(new URL("../../archon-daily-review/scripts/review.mjs", import.meta.url));

function measurement(command, repository, dir) {
  if (command === DAILY && repository === "TychoHenzen/archon-home") {
    return [process.execPath, [review, "collect", "--pick-only=true", `--dir=${dir}`]];
  }
  if (!/^[\w][\w.-]*\/[\w][\w.-]*$/u.test(repository)) return null;
  const read = /^gh (pr|issue) view ([1-9]\d*) --json (state|closedAt|mergedAt)$/u.exec(command);
  const gh = process.platform === "win32" ? "C:/Program Files/GitHub CLI/gh.exe" : "gh";
  if (read && !(read[1] === "issue" && read[3] === "mergedAt")) {
    return [gh, [read[1], "view", read[2], "--json", read[3], "--repo", repository]];
  }
  if (command === "gh run list --json conclusion,status,workflowName") {
    return [gh, ["run", "list", "--json", "conclusion,status,workflowName", "--repo", repository]];
  }
  return null;
}

export function runCommand(command, { cwd, repository, dir, timeoutMs = COMMAND_MS, spawn = spawnSync } = {}) {
  const request = measurement(command, repository, dir);
  if (!request) {
    const ran = { exit: null, timedOut: false, error: "Unapproved follow-up measurement", truncated: false, bytes: 0 };
    return { output: "", ran };
  }
  const [file, args] = request;
  const result = spawn(file, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const timedOut = result.error?.code === "ETIMEDOUT";
  const error = result.error && !timedOut ? String(result.error.message ?? result.error) : "";
  let stdout = String(result.stdout ?? "");
  if (command === DAILY && result.status === 0 && JSON.parse(stdout).state === "preview") {
    const { window, workflows, failures } = readJson(join(dir, "digest.json"));
    stdout = JSON.stringify({ window, workflows, failures });
  }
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
    const daily = join(dir, `daily-${issue}`);
    const done = runCommand(command, { cwd, timeoutMs, spawn, repository: queue.repository, dir: daily });
    writeFileSync(outputPath(dir, issue), done.output);
    ran[issue] = done.ran;
  }
  writeJson(ranPath(dir), ran);
  const outcomes = Object.values(ran);
  const failed = outcomes.filter(({ exit, timedOut, error }) => exit !== 0 || timedOut || error !== "").length;
  return JSON.stringify({ count: outcomes.length, failed });
}
