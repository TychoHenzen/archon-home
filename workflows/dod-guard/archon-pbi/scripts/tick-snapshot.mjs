// The Project read of a queue tick that only plans from it: the discovery and
// follow-up queues' collect steps. A tick that cannot read the Project this
// time, for want of GitHub API budget or because the Project changed under the
// read (project-changed.mjs), ends busy, and the next tick reads it again.
import { unlessDeferred } from "../../archon-shared/scripts/project-changed.mjs";
import { snapshot } from "./queue.mjs";

// `{ project }` when the snapshot was read, else `{ busy }`: the collected
// state that gives the tick up, with the reason. A read that fails for any
// other reason, such as a refused token, throws. `read` is the tests' seam.
export function tickSnapshot(options, read = snapshot) {
  const busy = (reason) => ({ busy: { state: "busy", count: 0, reason } });
  return unlessDeferred(() => ({ project: read(options) }), busy);
}
