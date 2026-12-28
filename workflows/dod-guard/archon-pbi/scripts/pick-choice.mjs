// What a queue's pick does first: it goes busy when another run of its queue is
// live or the machine is short of memory, and otherwise reads the Project.
import { memoryShortfall } from "../../archon-shared/scripts/memory.mjs";
import { pickRead } from "./pick-read.mjs";
import { busyReason } from "./runs.mjs";

// A run's one pick takes one root. It goes idle when another run of the same
// queue is live, or when pickFrom takes none; `workflow` is the queue's
// workflow name and WORKFLOW_ID this run's id, which Archon gives every node.
// With --pick-only=true it says which root it would take and changes nothing
// on GitHub, so the merge queue does not apply the closure plan either. A
// machine with too little RAM and page file left (`memoryMb`, memory.mjs) is
// busy as well, before any read starts: the next tick picks.
export function choose(options, { status } = {}) {
  const { workflow, pickOnly, memoryMb } = options;
  const busy = busyReason(workflow, status, options.deadline) || memoryShortfall(memoryMb);
  if (busy) {
    return { state: "busy", issue: null, reason: busy };
  }
  return pickRead({ ...options, preview: pickOnly === "true" });
}
