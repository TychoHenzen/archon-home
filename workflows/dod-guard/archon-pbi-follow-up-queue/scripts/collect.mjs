// pbi-follow-up-queue's collect node: finds the follow-up issues on the
// repository's Project whose result a command can show now, and queues them
// for the worker run. A follow-up is due once the issue it follows has
// closed (design decision 3 of #162), unless the queue already asked the
// owner about it, or it waits for the owner's answer on a hold.
import { mkdirSync } from "node:fs";
import process from "node:process";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { classify, snapshot } from "../../archon-pbi/scripts/queue.mjs";
import { busyReason, liveRuns } from "../../archon-pbi/scripts/runs.mjs";
import { tickSnapshot } from "../../archon-pbi/scripts/tick-snapshot.mjs";
import { countOption } from "../../archon-shared/scripts/cli.mjs";
import { unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { collectedPath, queuePath, writeJson } from "./run-files.mjs";
import { gather } from "./collect-due.mjs";
export { followUpGroups, daysSince, gather } from "./collect-due.mjs";

// Picks the follow-ups this run checks, up to `max`, oldest first. It reads
// the Project as the queues do and writes nothing there.
function choose({ repository, dir, workflow, preview, max, askAfterDays, now }, { live, read: readSnapshot }) {
  const busy = busyReason(workflow, live);
  if (busy) {
    return { state: "busy", count: 0, reason: busy };
  }
  // A tick GitHub's API budget cannot pay for, or whose read found the Project
  // changed, is busy too: the next one reads.
  const read = tickSnapshot({ queue: "follow-up", repository, dir, apply: false }, readSnapshot);
  if (read.busy) {
    return read.busy;
  }
  const { due, waiting } = gather(runProcess, { repository, classified: classify(read.project), now });
  const left = waiting.length > 0 ? `; not due: ${waiting.join("; ")}` : "";
  if (due.length === 0) {
    return { state: "idle", count: 0, reason: `no follow-up is due${left}` };
  }
  const taken = due.slice(0, max);
  const each = ({ issue, follows, days }) => `#${issue} (follows ${follows}, closed ${days} days ago)`;
  const named = `${taken.length} of the ${due.length} due: ${taken.map(each).join(", ")}`;
  if (preview) {
    return { state: "preview", count: taken.length, reason: `would check ${named}${left}` };
  }
  writeJson(queuePath(dir), { repository, base: null, askAfterDays, followUps: taken });
  return { state: "ready", count: taken.length, reason: `${named}${left}` };
}

// With --pick-only=true it says which follow-ups it would check and changes
// nothing on GitHub. The result is also written to collected.json for report.
// --ask-after-days has no default here: the workflow input holds the one default.
// `reads` is the tests' seam: the runs that are live and the Project snapshot.
export function collectCommand(
  {
    repository,
    dir,
    workflow,
    "pick-only": pickOnly = "false",
    limit = "10",
    "ask-after-days": askAfter,
    now = Date.now(),
  },
  reads = {},
) {
  const max = countOption(limit, "limit");
  const askAfterDays = countOption(askAfter, "ask-after-days");
  mkdirSync(dir, { recursive: true });
  // A connection lost while it reads ends the tick busy, and the next one waits for it (network.mjs).
  const preview = pickOnly === "true";
  const { live = () => liveRuns(process.cwd()), read = snapshot } = reads;
  const options = { repository, dir, workflow, preview, max, askAfterDays, now: Number(now) };
  const take = () => choose(options, { live, read });
  const chosen = unlessOffline(take, (reason) => ({ state: "busy", count: 0, reason }));
  writeJson(collectedPath(dir), chosen);
  return JSON.stringify(chosen);
}
