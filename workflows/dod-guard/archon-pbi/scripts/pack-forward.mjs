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

// Where the checkout stands, or why it cannot be fast-forwarded.
export function readCheckout(git) {
  const branch = git(["branch", "--show-current"]);
  if (!branch.ok) {
    return { problem: `git could not read the checkout: ${branch.err}` };
  }
  if (branch.out !== BRANCH) {
    return { problem: `it is on ${branch.out ? `branch ${branch.out}` : "a detached HEAD"}, not ${BRANCH}` };
  }
  const changed = git(["status", "--porcelain", "--untracked-files=no"]);
  if (!changed.ok) {
    return { problem: `git could not read the checkout: ${changed.err}` };
  }
  // Each porcelain line is two status letters, a space and the path, so it is
  // read untrimmed: a trim would take the leading space of " M path".
  const files = changed.raw.split(/\r?\n/u).filter(Boolean);
  if (files.length > 0) {
    return { problem: `it has uncommitted changes to ${files.length} tracked file(s), such as ${files[0].slice(3)}` };
  }
  return {};
}

// Fetches origin's main and fast-forwards to it, recording the write with a
// fingerprint of the pack on each side of it.
export function fastForward(git, { places, now, print }) {
  const fetched = git(["fetch", "--quiet", "origin", BRANCH]);
  if (!fetched.ok) {
    return { outcome: "problem", problem: `git could not fetch origin ${BRANCH}: ${fetched.err}` };
  }
  const counts = git(["rev-list", "--left-right", "--count", `HEAD...origin/${BRANCH}`]);
  const [ahead, behind] = counts.out.split(/\s+/u).map(Number);
  if (!counts.ok || Number.isNaN(ahead) || Number.isNaN(behind)) {
    return { outcome: "problem", problem: `git could not compare HEAD with origin/${BRANCH}: ${counts.err}` };
  }
  if (ahead > 0) {
    return { outcome: "problem", problem: `it has ${ahead} commit(s) that origin/${BRANCH} does not` };
  }
  if (behind === 0) {
    return { outcome: "current" };
  }
  const from = git(["rev-parse", "HEAD"]).out;
  const to = git(["rev-parse", `origin/${BRANCH}`]).out;
  const start = new Date(now()).toISOString();
  appendFileSync(places.writes, `${JSON.stringify({ start, from, to, before: print(places.pack) })}\n`);
  const merged = git(["merge", "--ff-only", "--quiet", `origin/${BRANCH}`]);
  const end = new Date(now()).toISOString();
  appendFileSync(places.writes, `${JSON.stringify({ start, end, after: print(places.pack) })}\n`);
  if (!merged.ok) {
    return { outcome: "problem", problem: `git would not fast-forward to origin/${BRANCH}: ${merged.err}` };
  }
  return { outcome: "updated", from, to, behind };
}
