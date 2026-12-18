// A dead worker run's worktree beside its issue's checkout and GitHub (#214).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { RESUMES } from "../dead-marks.mjs";
import { commitFile, issueBranch } from "./origin.mjs";

export const RUN = "worker-1";
const KEPT = ["refs/heads/kept/"];

// The issue's checkout and GitHub, with a second worktree on the branch the
// dead run worked on: two tracked files edited and one new file, none of them
// in a commit.
export function deadWorktree(t, { edit = true } = {}) {
  const { repo, origin } = issueBranch(t, "codex/3-fix-the-queue");
  commitFile(repo, "b.txt");
  const worktree = scratch(t, "dead-worktree-");
  git(repo, ["worktree", "add", "-q", "-b", "codex/3-dead-run", worktree]);
  const head = git(worktree, ["rev-parse", "HEAD"]);
  if (edit) {
    writeFileSync(join(worktree, "a.txt"), "half done\n");
    writeFileSync(join(worktree, "b.txt"), "half done\n");
    writeFileSync(join(worktree, "new.txt"), "half done\n");
  }
  return { repo, origin, worktree, head };
}

export const keptOnGitHub = (origin) =>
  git(origin, ["for-each-ref", "--format=%(refname:short)", ...KEPT]).split(/\r?\n/u).filter(Boolean);

// Sweeps until the run's resumes are spent, so the next sweep abandons it.
export function spent(sweeper) {
  for (let death = 0; death < RESUMES; death += 1) {
    sweeper.sweep();
    sweeper.age();
  }
}
