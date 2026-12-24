// The tick's work node, with one more look before it starts a worker (#267).
// The pick found no live worker on the issue, but a failed worker someone has
// resumed since then, running again or waiting to start, would fight the new
// one over the issue's branch. With such a run the tick starts nothing and
// ends as "gave-up", so it is busy and the issue stays as it was.
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { workerOf } from "../../archon-shared/scripts/worker.mjs";
import { liveWorker } from "./live-holder.mjs";
import { readJson, writeJson } from "./pbi-io.mjs";
import { WORK_FILE, workCommand } from "./pbi-work.mjs";
import { liveRunsOf } from "./run-list.mjs";
import { workOutput } from "./work-output.mjs";

// The issue the pick chose, or null when there is no pick to look at: the
// work command itself says what is wrong with a tick that has none.
function pickedIssue(dir) {
  const file = join(dir, "pick.json");
  const chosen = existsSync(file) ? readJson(file) : null;
  return chosen?.state === "picked" ? chosen.issue : null;
}

// `live` reads the live runs and `start` is the work command, the tests' seams.
// ASSUMPTION: a list of runs that cannot be read fails the node, because a tick
// that cannot tell would otherwise start the second run blind.
export function guardedWorkCommand(options, { live = liveRunsOf, start = workCommand } = {}) {
  const { workflow, dir } = options;
  const [worker, issue, self] = [workerOf(workflow), pickedIssue(dir), process.env.WORKFLOW_ID];
  const running = worker && issue && self ? liveWorker(live(process.cwd()), { worker, issue, self }) : null;
  if (!running) {
    return start(options);
  }
  const named = `${running.workflow_name} ${running.id}`;
  const reason = `#${issue} already has a live run, ${named}, so no second worker was started`;
  const held = { outcome: "gave-up", run: null, reason };
  writeJson(join(dir, WORK_FILE), held);
  return workOutput(held, issue);
}
