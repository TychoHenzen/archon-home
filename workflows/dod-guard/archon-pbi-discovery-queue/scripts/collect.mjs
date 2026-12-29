// pbi-discovery-queue's collect node: gathers the undecided records from the
// discoveries comments that pbi queue runs left on their roots, and queues
// them for the deciding session.
import { mkdirSync } from "node:fs";
import process from "node:process";
import {
  discoveriesOf,
  LABEL,
  listComments,
  refOf,
  runProcess,
  unmarkIssue,
} from "../../archon-pbi/scripts/discoveries.mjs";
import { classify, snapshot } from "../../archon-pbi/scripts/queue.mjs";
import { discoveryGate } from "../../archon-pbi/scripts/route.mjs";
import { busyReason, liveRuns } from "../../archon-pbi/scripts/runs.mjs";
import { tickSnapshot } from "../../archon-pbi/scripts/tick-snapshot.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { countOption } from "../../archon-shared/scripts/cli.mjs";
import { unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { openHousekeeping } from "./housekeeping.mjs";
import { collectedPath, queuePath, writeJson } from "./run-files.mjs";

// The records of `found`, one issue's discoveries comments, that have no
// decision yet.
function undecided(issue, found) {
  return found
    .filter(({ data }) => data)
    .flatMap(({ commentId, data }) =>
      data.records.flatMap(({ title, where, evidence, effect, decision }, index) => {
        if (decision !== null) return [];
        const ref = refOf(issue, commentId, index);
        return [{ ref, issue, run: data.run, queue: data.queue ?? "", title, where, evidence, effect }];
      }),
    );
}

// The undecided records on every labelled issue, oldest issue first. An issue
// whose records are all decided is `settled`: it kept the label only because
// an earlier pass stopped before removing it. A record comment that does not
// parse is `damaged`, and its issue keeps the label so a person sees it.
export function gather(run, { repository }) {
  const args = ["issue", "list", "--repo", repository, "--label", LABEL, "--state", "all", "--limit", "200"];
  const listed = ghJson(run, [...args, "--json", "number"], `listing the issues labelled ${LABEL}`);
  const records = [];
  const settled = [];
  const damaged = [];
  for (const issue of listed.map(({ number }) => number).sort((a, b) => a - b)) {
    const found = listComments(run, repository, issue).map(discoveriesOf).filter(Boolean);
    const broken = found.filter(({ problem }) => problem);
    damaged.push(...broken.map(({ commentId, problem }) => `#${issue} comment ${commentId}: ${problem}`));
    const waiting = undecided(issue, found);
    records.push(...waiting);
    if (waiting.length === 0 && broken.length === 0) {
      settled.push(issue);
    }
  }
  return { records, settled, damaged };
}

// Why the run takes no record on this reading of the Project, as its report,
// or null. It reads the Project as the queues do and writes nothing there.
function gateOf({ repository, dir, waiting }, readSnapshot) {
  // A tick GitHub's API budget cannot pay for, or whose read found the Project
  // changed, is busy too: the next one reads.
  const read = tickSnapshot({ queue: "discovery", repository, dir, apply: false }, readSnapshot);
  if (read.busy) {
    return read.busy;
  }
  const gated = discoveryGate(classify(read.project), waiting);
  return gated ? { state: "idle", count: 0, reason: gated } : null;
}

function unmarkSettled(run, settled, repository) {
  for (const issue of settled) {
    unmarkIssue(run, { repository, issue });
  }
}

// The report of the records of `found` the run decides, at most `max` of them,
// queued for the session unless this is only a preview.
function chosen(found, { repository, dir, preview, max }, run = runProcess) {
  const records = found.records.slice(0, max);
  const unread = found.damaged.length > 0 ? `; unreadable: ${found.damaged.join("; ")}` : "";
  if (records.length === 0) {
    return { state: "idle", count: 0, reason: `no discovery waits for a decision${unread}` };
  }
  const taken = `${records.length} of the ${found.records.length} waiting`;
  if (preview) {
    const refs = records.map(({ ref }) => ref).join(", ");
    return { state: "preview", count: records.length, reason: `would decide ${taken}: ${refs}${unread}` };
  }
  // The combined issue a run adds records to: one that was split or replaced
  // is not built, so queue.json names none and the session files a new one.
  const [housekeeping = null] = openHousekeeping(run, repository);
  writeJson(queuePath(dir), { repository, base: null, housekeeping, records });
  return { state: "ready", count: records.length, reason: `${taken}${unread}` };
}

// The run takes no record while `waiting` roots or more already wait for the
// refine and build queues (route-gates.mjs discoveryGate), a pick-only run as well.
function choose(run, { live, read }, github = runProcess) {
  const busy = busyReason(run.workflow, live);
  if (busy) {
    return { state: "busy", count: 0, reason: busy };
  }
  const found = gather(github, { repository: run.repository });
  if (!run.preview) {
    unmarkSettled(github, found.settled, run.repository);
  }
  if (found.records.length > 0) {
    const gated = gateOf(run, read);
    if (gated) {
      return gated;
    }
  }
  return chosen(found, run, github);
}

// With --pick-only=true it says which records it would decide and changes
// nothing on GitHub. The result is also written to collected.json for report.
// --waiting-limit has no default here: the workflow input holds the one default.
// `reads` is the tests' seam: the runs that are live and the Project snapshot.
export function collectCommand(
  { repository, dir, workflow, "pick-only": pickOnly = "false", limit = "20", "waiting-limit": waitingLimit },
  reads = {},
  github = runProcess,
) {
  const max = countOption(limit, "limit");
  const waiting = countOption(waitingLimit, "waiting-limit");
  mkdirSync(dir, { recursive: true });
  // A connection lost while it reads ends the tick busy, and the next one waits for it (network.mjs).
  const { live = () => liveRuns(process.cwd()), read = snapshot } = reads;
  const take = () => choose({ repository, dir, workflow, preview: pickOnly === "true", max, waiting }, { live, read }, github);
  const chosen = unlessOffline(take, (reason) => ({ state: "busy", count: 0, reason }));
  writeJson(collectedPath(dir), chosen);
  return JSON.stringify(chosen);
}
