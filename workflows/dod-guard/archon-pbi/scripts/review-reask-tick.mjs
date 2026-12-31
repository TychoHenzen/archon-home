import { shortOfRoom } from "./dispatch-room.mjs";
import { askedIssues, liveRunsIn, mainCheckout } from "./ask.mjs";
import { classify, snapshot } from "./queue.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { emptyReport, stopped, sweepSnapshot } from "./reask-tick.mjs";
import { holdsReviewReentry } from "./review-reentry-holds.mjs";

// The dispatch heartbeat retries due review plans independently of build work.
export function reviewReaskOf(
  args,
  { take = snapshot, runs = liveRunsIn, now = Date.now, runSweep = sweep } = {},
) {
  const report = { ...emptyReport(), due: [] };
  const deadline = now() + BUDGET_MS;
  try {
    const {
      repository,
      dir,
      picked,
      dispatch,
      stages = "",
      "pick-only": preview = "false",
    } = args;
    const skipped = preflightSkip(stages, dispatch);
    if (skipped) return { ...report, skipped };
    const taken = sweepSnapshot({ picked, repository, dir }, { take });
    const cwd = process.cwd();
    const home = mainCheckout(cwd);
    const plan = reviewPlan({ taken, runs: runs(home), repository, now });
    report.due = plan.map(({ number }) => number);
    if (preview === "true") return report;
    return runReviewSweep({ report, plan, repository, home, runs, cwd, deadline, runSweep, now });
  } catch (error) {
    return stopped(report, error);
  }
}

function preflightSkip(stages, dispatch) {
  if (stages.trim() && !stages.split(/[,\s]+/u).includes("merge")) {
    return "merge stage not selected";
  }
  return dispatch ? shortOfRoom(dispatch) : "";
}

function reviewPlan({ taken, runs, repository, now }) {
  const { groups } = classify(taken);
  const asking = askedIssues(runs, repository);
  const reviewBlocked = (issue) =>
    holdsReviewReentry({ runs, repository, issue, now: now() });
  return reaskPlan({ groups, issues: taken.issues, asking, reviewBlocked })
    .filter(({ act, due }) => act === "retry-review" && due <= now());
}

function runReviewSweep({ report, plan, repository, home, runs, cwd, deadline, runSweep, now }) {
  const reviewBlocked = (_repo, issue) =>
    holdsReviewReentry({ runs: runs(home), repository, issue, now: now() });
  return { ...report, ...runSweep({ plan, repository, cwd, deadline, reviewBlocked }) };
}
