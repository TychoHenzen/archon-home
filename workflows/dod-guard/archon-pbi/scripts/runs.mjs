// Which other runs of the Archon workflows are at work: another live run of the
// same queue. A queue's tick reads this before it takes work.
import process from "node:process";
import { queueNames } from "../../archon-shared/scripts/worker.mjs";
import { liveRuns, SilentStatus } from "./live-runs.mjs";

export { liveRuns, SilentStatus };

export const LIVE = new Set(["running", "pending", "paused"]);

// Another live run of the same queue holds a root this run would pick too.
// A trigger binding's capacity keeps its own runs apart; this keeps a run
// started by hand from working beside them. `runs` is `archon workflow
// status --json`'s list, which includes this run. A queue's worker run
// (worker.mjs) is the queue at work, so a live worker keeps the next tick
// from picking, as a live tick does.
export function busyWith(runs, workflow, self) {
  const names = queueNames(workflow);
  return runs.filter((run) => names.includes(run.workflow_name) && run.id !== self && LIVE.has(run.status));
}

// This run's id, which Archon gives every node as WORKFLOW_ID.
export function runId() {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error(
      "WORKFLOW_ID is not set; Archon sets it for every node of a run",
    );
  }
  return self;
}

// The live runs, or what a silent status failure says. Any other failure throws.
// `status` reads the runs of the folder it is given, the current one here.
export function listRuns(status, deadline = null) {
  try {
    return { runs: status(process.cwd(), deadline) };
  } catch (error) {
    if (error instanceof SilentStatus) {
      return { silent: error.message };
    }
    throw error;
  }
}

const timedRuns = (cwd, deadline) => liveRuns(cwd, undefined, deadline);

// Why another live run of `workflow` keeps this one from taking work, or ""
// when none does. A status command that ended without printing anything
// (SilentStatus) is busy too, so the tick takes nothing and the next one asks
// again; any other failure of it fails the run. Every queue's tick asks through
// this. `status` is the tests' seam.
export function busyReason(workflow, status = timedRuns, deadline = null) {
  const { runs, silent } = listRuns(status, deadline);
  if (silent) {
    return `${silent}, so this tick cannot tell whether ${workflow} is running and waits for the next one`;
  }
  const busy = busyWith(runs, workflow, runId());
  return busy.length === 0 ? "" : `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})`;
}

// The dispatch plan may perform the independent first-hold retry sweep.
// A manual build tick must leave that sweep alone while the plan is active.
export const planningDispatch = (runs, self) => runs.some((run) =>
  run.id !== self && LIVE.has(run.status) && run.workflow_name === "pbi-dispatch"
  && run.active_nodes?.includes("plan"));

export function reaskBusy(workflow, status = timedRuns) {
  const { runs, silent } = listRuns(status);
  if (silent) return `${silent}, so this tick cannot tell whether another sweep is running`;
  const self = runId();
  const busy = busyWith(runs, workflow, self);
  if (busy.length > 0) return `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})`;
  return planningDispatch(runs, self) ? "the dispatch plan is checking automatic holds" : "";
}
