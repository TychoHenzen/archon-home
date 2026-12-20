// Which other runs of the Archon workflows are at work: another live run of the
// same queue. A queue's tick reads this before it takes work.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { queueNames } from "../../archon-shared/scripts/worker.mjs";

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

// A status command that failed and printed nothing: a queue's tick goes busy on
// it (busyReason below), and the next tick lists the runs again. A failure that
// printed a message is a plain Error and fails the run.
export class SilentStatus extends Error {}

const STATUS = "archon workflow status";

const endedAs = ({ status, signal }) => (signal ? `was stopped by ${signal}` : `ended with exit code ${status}`);
// What the command printed: its stderr, else its stdout, with blank text as nothing.
const printed = ({ stderr, stdout }) => [stderr, stdout].map((text) => (text ?? "").trim()).find(Boolean) ?? "";

// How the status command failed, as an error, or null when it succeeded. The
// message names its exit code or the signal that stopped it, and what it printed.
function statusFailure(result) {
  if (result.error) {
    return new Error(`${STATUS} could not be started: ${result.error.message}`);
  }
  if (!result.signal && result.status === 0) {
    return null;
  }
  const how = `${STATUS} ${endedAs(result)}`;
  const said = printed(result);
  return said === "" ? new SilentStatus(`${how} and printed nothing`) : new Error(`${how}: ${said}`);
}

// `spawn` is the tests' seam.
export function liveRuns(cwd, spawn = spawnSync) {
  const result = spawn("archon", ["workflow", "status", "--json"], { cwd, encoding: "utf8" });
  const failure = statusFailure(result);
  if (failure) {
    throw failure;
  }
  return JSON.parse(result.stdout).runs;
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
function listRuns(status) {
  try {
    return { runs: status(process.cwd()) };
  } catch (error) {
    if (error instanceof SilentStatus) {
      return { silent: error.message };
    }
    throw error;
  }
}

// Why another live run of `workflow` keeps this one from taking work, or ""
// when none does. A status command that ended without printing anything
// (SilentStatus) is busy too, so the tick takes nothing and the next one asks
// again; any other failure of it fails the run. Every queue's tick asks through
// this. `status` is the tests' seam.
export function busyReason(workflow, status = liveRuns) {
  const { runs, silent } = listRuns(status);
  if (silent) {
    return `${silent}, so this tick cannot tell whether ${workflow} is running and waits for the next one`;
  }
  const busy = busyWith(runs, workflow, runId());
  return busy.length === 0 ? "" : `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})`;
}
