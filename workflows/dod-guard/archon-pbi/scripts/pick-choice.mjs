// What a queue's pick does first: it goes busy when another run of its queue is
// live or the machine is short of memory, and otherwise reads the Project.
import { memoryShortfall } from "../../archon-shared/scripts/memory.mjs";
import { pickRead } from "./pick-read.mjs";
import { busyWith, liveRuns, SilentStatus } from "./runs.mjs";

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
// again; any other failure of it fails the run. `status` is the tests' seam.
export function busyReason(workflow, status = liveRuns) {
  const { runs, silent } = listRuns(status);
  if (silent) {
    return `${silent}, so this tick cannot tell whether ${workflow} is running and waits for the next one`;
  }
  const busy = busyWith(runs, workflow, runId());
  return busy.length === 0 ? "" : `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})`;
}

// A run's one pick takes one root. It goes idle when another run of the same
// queue is live, or when pickFrom takes none; `workflow` is the queue's
// workflow name and WORKFLOW_ID this run's id, which Archon gives every node.
// With --pick-only=true it says which root it would take and changes nothing
// on GitHub, so the merge queue does not apply the closure plan either. A
// machine with too little RAM and page file left (`memoryMb`, memory.mjs) is
// busy as well, before any read starts: the next tick picks.
export function choose(options, { status } = {}) {
  const { workflow, pickOnly, memoryMb } = options;
  const busy = busyReason(workflow, status) || memoryShortfall(memoryMb);
  if (busy) {
    return { state: "busy", issue: null, reason: busy };
  }
  return pickRead({ ...options, preview: pickOnly === "true" });
}
