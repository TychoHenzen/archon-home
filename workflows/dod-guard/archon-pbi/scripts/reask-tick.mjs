// The build queue's sweep of parks whose question reaches nobody (reask.mjs),
// as one tick of the queue runs it after its pick (pbi.mjs reask).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { isBudgetShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { askedIssues, liveRunsIn, mainCheckout } from "./ask.mjs";
import { classify, snapshot } from "./queue.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { skipOf } from "./reask-tick-support.mjs";
import { waitStates } from "./waited.mjs";
import { holdsReviewReentry } from "./review-reentry-holds.mjs";

export { lateSweep } from "./reask-tick-support.mjs";
export { holdsReviewReentry } from "./review-reentry-holds.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const emptyReport = () => ({
  asked: [], unparked: [], released: [], retried: [], stuck: [],
  waiting: [], problems: [], later: [], skipped: "",
});

// The snapshot reask sweeps: the one pick saved seconds earlier at `picked`
// (closure-run.mjs takeSnapshot's annotated.json), so an idle tick takes one
// snapshot, not two. A pick that found nothing in the repository's saved
// snapshot, with GitHub showing no change since, copies that one there
// (pick-queue.mjs pickQueue), so such a tick takes none. The build queue's
// pick writes nothing on GitHub, so its snapshot is as true for the sweep as
// one taken now. Pick saves none when the budget was short or it failed
// before its read ended, and then reask takes its own under `dir`; a pick
// that lost its connection, found the Project changed or ran out of time
// (lateSweep) or found the machine low on memory (memorySweep) never gets
// here. `take` is the tests'
// seam.
// ASSUMPTION: a file that does not parse is one a step's route is writing
// again at that moment, since the steps start beside reask and save their
// snapshots to the same path, so it counts as missing.
export function sweepSnapshot(
  { picked, repository, dir },
  { take = snapshot } = {},
) {
  if (picked && existsSync(picked)) {
    try {
      return readJson(picked);
    } catch (error) {
      const why = `${picked} does not read (${error.message.trim()})`;
      process.stderr.write(`reask takes its own snapshot: ${why}\n`);
    }
  }
  mkdirSync(dir, { recursive: true });
  return take({ queue: "build", repository, dir, apply: false });
}

// What the pick wrote to pick.json at `chosen`, or null when it wrote none
// (a pick that failed before its write).
// Nothing goes wrong for the run when the sweep does: the problem is in its
// report, and the next run sweeps again.
export function stopped(report, error) {
  if (isBudgetShort(error)) {
    return { ...report, skipped: error.message };
  }
  const problem = `the sweep stopped: ${error.message.trim()}`;
  return { ...report, problems: [...report.problems, problem] };
}

// The sweep's report. It reads pick's snapshot (sweepSnapshot). `busy` is
// why another live run of the queue keeps this one from sweeping, or "", and
// `take` is the tests' seam.
export function reaskOf(args, { busy, take = snapshot }) {
  const deadline = Date.now() + BUDGET_MS;
  const report = emptyReport();
  try {
    const skipped = skipOf(args, busy);
    if (skipped) {
      return { ...report, skipped };
    }
    const { repository, dir, picked } = args;
    const taken = sweepSnapshot({ picked, repository, dir }, { take });
    const cwd = process.cwd();
    const asking = askedIssues(liveRunsIn(mainCheckout(cwd)), repository);
    const { groups } = classify(taken);
    const planned = reaskPlan({ groups, issues: taken.issues, asking })
      .filter(({ act }) => act !== "retry-review");
    return { ...report, ...sweep({ plan: waitStates(planned, taken), repository, cwd, deadline }) };
  } catch (error) {
    return stopped(report, error);
  }
}
