// The build queue's sweep of parks whose question reaches nobody (reask.mjs),
// as one tick of the queue runs it after its pick (pbi.mjs reask).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { isBudgetShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { LOW_MEMORY } from "../../archon-shared/scripts/memory.mjs";
import { shortOfRoom } from "./dispatch-room.mjs";
import { askedIssues, liveRunsIn, mainCheckout } from "./ask.mjs";
import { classify, snapshot } from "./queue.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { LIVE } from "./runs.mjs";
import { liveWorker } from "./live-holder.mjs";
import { waitStates } from "./waited.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const emptyReport = () => ({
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
function pickWritten(chosen) {
  return chosen && existsSync(chosen) ? readJson(chosen) : null;
}

const SKIPS = "the sweep skips this tick too, rather than read the Project";

// Why reask skips a tick whose pick lost its connection (`offline`), found the
// Project changed (`changed`) or ran out of time (pick-read.mjs pickRead's
// `ranOut`), or "". None saved a whole snapshot, so a read of the Project of
// reask's own would be a second one in the tick, or load on the machine that
// made the pick run out. The next tick sweeps again. `chosen` is the pick.json
// that pick wrote.
export function lateSweep(chosen) {
  const { offline, changed, ranOut, reason } = pickWritten(chosen) ?? {};
  if (offline || changed) {
    return reason;
  }
  return ranOut ? `${reason}; ${SKIPS} on a machine this slow` : "";
}

// Why reask skips a tick whose pick found the machine low on memory
// (memory.mjs memoryShortfall, which pick-choice.mjs choose checks before any
// read), or "". That pick saved no snapshot either, and the read of the
// Project that reask would take instead is the one the pick skipped to
// spare a machine that short. Every such reason starts with LOW_MEMORY (the
// pick writes no field beside it), and the next tick checks again, since its
// pick writes its own pick.json.
export function memorySweep(chosen) {
  const { reason } = pickWritten(chosen) ?? {};
  const low = typeof reason === "string" && reason.startsWith(LOW_MEMORY);
  return low ? `${reason}; ${SKIPS}` : "";
}

// Why this tick sweeps nothing, or "": a pick-only run writes nothing, and
// reask leaves the sweep to a live run of the queue, as pick leaves it the
// root.
function skipOf({ workflow, chosen, "pick-only": pickOnly = "false" }, busy) {
  if (pickOnly === "true") {
    return "a pick-only run writes nothing";
  }
  return lateSweep(chosen) || memorySweep(chosen) || busy(workflow);
}

// Nothing goes wrong for the run when the sweep does: the problem is in its
// report, and the next run sweeps again.
function stopped(report, error) {
  if (isBudgetShort(error)) {
    return { ...report, skipped: error.message };
  }
  const problem = `the sweep stopped: ${error.message.trim()}`;
  return { ...report, problems: [...report.problems, problem] };
}

// A known unrelated worker cannot starve this park. Unidentified incoming
// merge work only defers it briefly while native admission is in flight.
const ADMISSION_MS = 2 * 60_000;
export function holdsReviewReentry(runs, repository, issue, now = Date.now()) {
  const self = process.env.WORKFLOW_ID;
  if (askedIssues(runs, repository).has(issue)) return true;
  if (["pbi-merge-work", "pbi-build-work"].some((worker) => liveWorker(runs, { worker, issue, self }))) return true;
  return runs.some((run) => {
    if (run.id === self || !LIVE.has(run.status) || run.status === "paused") return false;
    const merge = ["pbi-merge-work", "pbi-merge-queue"].includes(run.workflow_name);
    const age = now - Date.parse(run.started_at ?? run.created_at);
    return merge && !Number(run.metadata?.inputs?.issue) && age >= 0 && age < ADMISSION_MS;
  });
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

// The dispatch heartbeat runs this independently of build and merge
// admission. It starts no worker. The next merge tick claims released roots.
export function reviewReaskOf(args, { take = snapshot, runs = liveRunsIn, now = Date.now, runSweep = sweep } = {}) {
  const report = { ...emptyReport(), due: [] };
  const deadline = now() + BUDGET_MS;
  try {
    const { repository, dir, picked, dispatch, stages = "", "pick-only": preview = "false" } = args;
    if (stages.trim() && !stages.split(/[,\s]+/u).includes("merge")) return { ...report, skipped: "merge stage not selected" };
    const short = dispatch && shortOfRoom(dispatch);
    if (short) return { ...report, skipped: short };
    const taken = sweepSnapshot({ picked, repository, dir }, { take });
    const cwd = process.cwd();
    const home = mainCheckout(cwd);
    const known = runs(home);
    const { groups } = classify(taken);
    const plan = reaskPlan({ groups, issues: taken.issues, asking: askedIssues(known, repository),
      reviewBlocked: (issue) => holdsReviewReentry(known, repository, issue, now()),
    }).filter(({ act, due }) => act === "retry-review" && due <= now());
    report.due = plan.map(({ number }) => number);
    if (preview === "true") return report;
    const reviewBlocked = (_repo, issue) => holdsReviewReentry(runs(home), repository, issue, now());
    return { ...report, ...runSweep({ plan, repository, cwd, deadline, reviewBlocked }) };
  } catch (error) {
    return stopped(report, error);
  }
}
