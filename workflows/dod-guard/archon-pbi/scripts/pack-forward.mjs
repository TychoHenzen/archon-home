// Fast-forwards the live pack to origin/main with git, or says why its
// checkout cannot be moved, and records when it wrote files.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, renameSync, writeFileSync } from "node:fs";
import process from "node:process";
import { MINUTE } from "./pack-copy.mjs";

const GIT_TIMEOUT_MS = 2 * MINUTE;
export const BRANCH = "main";
export const firstLine = (text) => String(text ?? "").trim().split(/\r?\n/u)[0].slice(0, 300);

export function gitRunner(home) {
  return (args) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    const result = spawnSync("git", ["-C", home, ...args], { encoding: "utf8", env, timeout: GIT_TIMEOUT_MS });
    const err = result.error ? result.error.message : result.stderr;
    const raw = String(result.stdout ?? "");
    return { ok: result.status === 0, out: raw.trim(), raw, err: firstLine(err) };
  };
}

// Written to a temporary name and renamed over the file, so a reader never
// sees it half written.
export function writeAtomic(path, text) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

// Why the checkout is not on the branch a fast-forward can move, or "".
function branchProblem(git) {
  const branch = git(["branch", "--show-current"]);
  if (!branch.ok) {
    return `git could not read the checkout: ${branch.err}`;
  }
  if (branch.out !== BRANCH) {
    return `it is on ${branch.out ? `branch ${branch.out}` : "a detached HEAD"}, not ${BRANCH}`;
  }
  return "";
}

// Why uncommitted changes stop a fast-forward, or "".
function changesProblem(git) {
  const changed = git(["status", "--porcelain", "--untracked-files=no"]);
  if (!changed.ok) {
    return `git could not read the checkout: ${changed.err}`;
  }
  // Each porcelain line is two status letters, a space and the path, so it is
  // read untrimmed: a trim would take the leading space of " M path".
  const files = changed.raw.split(/\r?\n/u).filter(Boolean);
  if (files.length > 0) {
    return `it has uncommitted changes to ${files.length} tracked file(s), such as ${files[0].slice(3)}`;
  }
  return "";
}

// Where the checkout stands, or why it cannot be fast-forwarded.
export function readCheckout(git) {
  const problem = branchProblem(git) || changesProblem(git);
  return problem ? { problem } : {};
}

const stuck = (problem) => ({ outcome: "problem", problem });

// How many commits origin's branch is ahead of HEAD, or why HEAD cannot be
// fast-forwarded to it.
function behindOrigin(git) {
  const counts = git(["rev-list", "--left-right", "--count", `HEAD...origin/${BRANCH}`]);
  const [ahead, behind] = counts.out.split(/\s+/u).map(Number);
  if (!counts.ok || Number.isNaN(ahead) || Number.isNaN(behind)) {
    return { problem: `git could not compare HEAD with origin/${BRANCH}: ${counts.err}` };
  }
  return ahead > 0 ? { problem: `it has ${ahead} commit(s) that origin/${BRANCH} does not` } : { behind };
}

// The fast-forward itself, recorded with a fingerprint of the pack on each
// side of it.
function recordedMerge(git, { places, now, print }, behind) {
  const from = git(["rev-parse", "HEAD"]).out;
  const to = git(["rev-parse", `origin/${BRANCH}`]).out;
  const start = new Date(now()).toISOString();
  appendFileSync(places.writes, `${JSON.stringify({ start, from, to, before: print(places.pack) })}\n`);
  const merged = git(["merge", "--ff-only", "--quiet", `origin/${BRANCH}`]);
  const end = new Date(now()).toISOString();
  appendFileSync(places.writes, `${JSON.stringify({ start, end, after: print(places.pack) })}\n`);
  if (!merged.ok) {
    return stuck(`git would not fast-forward to origin/${BRANCH}: ${merged.err}`);
  }
  return { outcome: "updated", from, to, behind };
}

// Fetches origin's main and fast-forwards to it.
export function fastForward(git, run) {
  const fetched = git(["fetch", "--quiet", "origin", BRANCH]);
  if (!fetched.ok) {
    return stuck(`git could not fetch origin ${BRANCH}: ${fetched.err}`);
  }
  const { behind, problem } = behindOrigin(git);
  if (problem) {
    return stuck(problem);
  }
  return behind === 0 ? { outcome: "current" } : recordedMerge(git, run, behind);
}
