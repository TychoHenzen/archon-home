// Runs git and Archon for the worktree cleanup, with the settings and retries
// each needs on Windows, and compares their paths.

import { spawnSync } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import process from "node:process";

// Git could not open the global config: Archon was rewriting it at that
// moment (see safedirs.mjs), and git stopped before it did anything.
const CONFIG_BUSY = /\.gitconfig': Permission denied/u;

// Git for Windows cannot delete a path longer than 260 characters unless
// core.longpaths is on, and a Godot shader cache inside a worktree goes past
// that. Git drops a worktree's registration even when deleting its folder
// fails, and Archon never removes a folder git no longer knows. So every git
// this script runs, and every git the archon it starts runs, gets
// core.longpaths through the environment, appended after any config entries
// already there. No saved config changes.
export function gitEnv(base = process.env) {
  const count = Number.parseInt(base.GIT_CONFIG_COUNT ?? "0", 10);
  const next = Number.isInteger(count) && count >= 0 ? count : 0;
  return {
    ...base,
    GIT_CONFIG_COUNT: String(next + 1),
    [`GIT_CONFIG_KEY_${next}`]: "core.longpaths",
    [`GIT_CONFIG_VALUE_${next}`]: "true",
  };
}

export const GIT_ATTEMPTS = 3;
const RETRY_MS = 500;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// One run of the command, and what it printed.
function runOnce(command, args, { cwd, spawn, timeout }) {
  const result = spawn(command, args, {
    cwd, env: gitEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    ...(timeout === undefined ? {} : { timeout }),
  });
  if (result.error) {
    throw Object.assign(new Error(`${command} did not start: ${result.error.message}`), { code: result.error.code });
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const isFinal = ({ status, stderr }, attemptsLeft) => status === 0 || attemptsLeft <= 0 || !CONFIG_BUSY.test(stderr);

// Runs the command, and again after a pause, up to `attempts` times in all,
// while it fails because the global git config could not be opened.
function runProcess(command, args, { cwd, attempts = 1, spawn = spawnSync, sleep = sleepSync, timeout }) {
  for (let attempt = 1; ; attempt += 1) {
    const done = runOnce(command, args, { cwd, spawn, timeout });
    if (isFinal(done, attempts - attempt)) return done;
    sleep(RETRY_MS);
  }
}

// Archon runs once: a second cleanup would no longer list what the first
// removed. Every git this script runs only reads, so each can run again, and
// the one write that goes through runGit, in safedirs.mjs, already repeats.
export const runArchon = (args) => runProcess("archon", args, {});
export const runGit = (cwd, args, options) => runProcess("git", args, { cwd, attempts: GIT_ATTEMPTS, ...options });

export function gitOut(git, cwd, args) {
  const result = git(cwd, args);
  if (result.status !== 0) {
    // Git's own message goes on a line of its own, so the failed-run sentence
    // finds its fatal: line and groups entries by cause, not by folder.
    throw new Error(`git ${args.join(" ")} failed in ${cwd}:\n${result.stderr.trim()}`);
  }
  return result.stdout;
}

export const lines = (text) => text.split(/\r?\n/u).filter((line) => line.trim() !== "");

// Windows paths compare without case and with either slash.
export function samePath(a, b) {
  const norm = (p) => resolve(p).replaceAll("\\", "/").replace(/\/+$/u, "");
  return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

export function inside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}
