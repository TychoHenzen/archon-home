// Two worker runs on one issue (#267): the issue's branch is checked out in the
// worktree of a live run, and another run of the same issue, the one a person
// resumed, reaches its own checkout of that branch.
import { join } from "node:path";
import { git, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { checkoutBranch } from "../branch.mjs";
import { issueBranch } from "./origin.mjs";
import { runIdAs } from "./run-id.mjs";

export const BRANCH = "codex/3-fix-the-queue";
export const OWN = "run-resumed";
export const HOLDER = "run-fresh";

// A live merge run of issue `issue`, working in `path`, as Archon lists it.
export const liveRun = (path, { id = HOLDER, issue = "3", status = "running" } = {}) => ({
  id,
  workflow_name: "pbi-merge-work",
  status,
  working_path: path,
  metadata: { inputs: { issue } },
});

// The branch checked out in a worktree of its own, as the other run holds it,
// and the repository's checkout, which has left it. `runsFor(path)` is what
// Archon lists as live, and `step()` is this run's checkout node.
export function collision(t, runsFor) {
  const setup = issueBranch(t, BRANCH);
  git(setup.repo, ["switch", "-q", setup.base]);
  const worktree = join(scratch(t, "holder-"), "task-pbi-merge-work-191d7914");
  git(setup.repo, ["worktree", "add", "-q", worktree, BRANCH]);
  runIdAs(t, OWN);
  const opts = { branch: BRANCH, issue: 3, owner: "complete-pr", dir: setup.dir };
  const step = () => checkoutBranch(setup.repo, opts, { runs: () => runsFor(worktree) });
  return { ...setup, worktree, step };
}
