// What the kept-work tests of #88 share: the issue's branch, task-1's files
// and the check its step plan starts with.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const BRANCH = "codex/3-fix-the-queue";

// Task-1's step plan names two files, a.txt and b.txt, and its first check is
// `git diff --quiet <base> HEAD -- a.txt b.txt`: it exits 1 once an earlier
// run's half-done edits sit on the branch, and the session then reports a
// plan defect (CardCleaner #538).
export function planCheck(repo, base) {
  const args = ["diff", "--quiet", base, "HEAD", "--", "a.txt", "b.txt"];
  return spawnSync("git", args, { cwd: repo }).status;
}

// A build stage cut off partway through task-1: one file edited, one new.
export function halfDone(repo) {
  writeFileSync(join(repo, "a.txt"), "half done\n");
  writeFileSync(join(repo, "b.txt"), "half done\n");
}
