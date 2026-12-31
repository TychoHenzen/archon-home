// Read the Project's shared snapshot and exact merge readiness.
import { withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { GITHUB, takeSnapshot } from "./closure-run.mjs";
import { inTime } from "./deadline.mjs";
import { readiness } from "./ready.mjs";
import { classify } from "./queue-classify.mjs";

export { classify } from "./queue-classify.mjs";

// The merge queue alone applies the closure plan: it closes delivered issues
// and sets them Done, even ones merged by hand, so only one queue ever writes
// it. The other queues read the same snapshot and leave it alone, and so does
// a run told not to write (`apply` false). It throws BudgetShort when GitHub's
// API budget is too low to take it (gh-budget.mjs).
export function snapshot(options) {
  return withinBudget(() => takeSnapshot(options));
}

// Merge readiness decides between the build and the merge queue, so only
// In Progress roots need it; `only` limits the reads to one root.
export function readinessOf(classified, readPulls, only = null) {
  const verdicts = new Map();
  for (const group of classified.groups) {
    const wanted = only === null || group.rootIssueNumber === only;
    if (wanted && group.kind === "in-progress") {
      verdicts.set(
        group.rootIssueNumber,
        readiness(group.rootIssueNumber, {
          branches: classified.branches, readPulls, policy: group.policy,
        }),
      );
    }
  }
  return verdicts;
}

// A pick passes its `deadline` (deadline.mjs), and the read throws OutOfTime
// once it passes; no read of a pull request starts after it either. `reads`
// replaces any of GITHUB's (closure-run.mjs) in a test.
export function readQueue(options, reads = {}) {
  const { repository, only = null, flow = "plan", deadline = null } = options;
  const github = { ...GITHUB, ...reads };
  const read = () => {
    const taken = takeSnapshot(options, github);
    const classified = classify(taken, { flow, repository });
    const pulls = github.pulls(repository);
    const timed = (branch, policyNumber) => {
      inTime(deadline);
      return pulls(branch, policyNumber);
    };
    return { classified, verdicts: readinessOf(classified, timed, only) };
  };
  return withinBudget(read, { limits: github.limits });
}
