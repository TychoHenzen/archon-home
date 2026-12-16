// pbi-discovery-queue's collect node: gathers the undecided records from the
// discoveries comments that pbi queue runs left on their roots, and queues
// them for the deciding session.
import { execFileSync } from "node:child_process";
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
import { busyWith, liveRuns } from "../../archon-pbi/scripts/runs.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { countOption } from "../../archon-shared/scripts/cli.mjs";
import { isBudgetShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { HOUSEKEEPING } from "./decisions.mjs";
import { collectedPath, queuePath, writeJson } from "./run-files.mjs";

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// The open combined housekeeping issues in `repository`, oldest first.
export function openHousekeeping(run, repository) {
  const args = ["issue", "list", "--repo", repository, "--label", HOUSEKEEPING, "--state", "open", "--limit", "100"];
  const listed = ghJson(run, [...args, "--json", "number"], `listing ${repository}'s open ${HOUSEKEEPING} issues`);
  return listed.map(({ number }) => number).sort((a, b) => a - b);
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
    const waiting = found
      .filter(({ data }) => data)
      .flatMap(({ commentId, data }) =>
        data.records.flatMap(({ title, where, evidence, effect, decision }, index) =>
          decision === null
            ? [{ ref: refOf(issue, commentId, index), issue, run: data.run, queue: data.queue ?? "", title, where, evidence, effect }]
            : [],
        ),
      );
    records.push(...waiting);
    if (waiting.length === 0 && broken.length === 0) {
      settled.push(issue);
    }
  }
  return { records, settled, damaged };
}

// The deciding session reads the code as it is on the default branch now, so
// a record already fixed there is dropped. The worker run's own worktree is
// detached at that commit with its submodules moved along, which leaves the
// checkout clean. The tick leaves this to the worker: it has no worktree to
// move.
export function detachAtBase(repo) {
  const view = ghJson(runProcess, ["repo", "view", "--json", "defaultBranchRef"], "reading the default branch");
  const branch = view.defaultBranchRef.name;
  git(["fetch", "-q", "origin", branch], repo);
  git(["switch", "--detach", "-q", `origin/${branch}`], repo);
  syncSubmodules(repo);
  return { branch, sha: git(["rev-parse", "HEAD"], repo) };
}

// The run takes no record while `waiting` roots or more already wait for the
// refine and build queues (route.mjs discoveryGate), a pick-only run as well.
// It reads the Project as the queues do and writes nothing there.
function choose({ repository, dir, workflow, preview, max, waiting }) {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const busy = busyWith(liveRuns(process.cwd()), workflow, self);
  if (busy.length > 0) {
    return { state: "busy", count: 0, reason: `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})` };
  }
  // A tick GitHub's API budget cannot pay for is busy too: the next one reads.
  let project;
  try {
    project = snapshot({ queue: "discovery", repository, dir, apply: false });
  } catch (error) {
    if (isBudgetShort(error)) {
      return { state: "busy", count: 0, reason: error.message };
    }
    throw error;
  }
  const gated = discoveryGate(classify(project), waiting);
  if (gated) {
    return { state: "idle", count: 0, reason: gated };
  }
  const found = gather(runProcess, { repository });
  if (!preview) {
    for (const issue of found.settled) {
      unmarkIssue(runProcess, { repository, issue });
    }
  }
  const records = found.records.slice(0, max);
  const unread = found.damaged.length > 0 ? `; unreadable: ${found.damaged.join("; ")}` : "";
  if (records.length === 0) {
    return { state: "idle", count: 0, reason: `no discovery waits for a decision${unread}` };
  }
  const taken = `${records.length} of the ${found.records.length} waiting`;
  if (preview) {
    return { state: "preview", count: records.length, reason: `would decide ${taken}: ${records.map(({ ref }) => ref).join(", ")}${unread}` };
  }
  const [housekeeping = null] = openHousekeeping(runProcess, repository);
  writeJson(queuePath(dir), { repository, base: null, housekeeping, records });
  return { state: "ready", count: records.length, reason: `${taken}${unread}` };
}

// With --pick-only=true it says which records it would decide and changes
// nothing on GitHub. The result is also written to collected.json for report.
// --waiting-limit has no default here: the workflow input holds the one default.
export function collectCommand({ repository, dir, workflow, "pick-only": pickOnly = "false", limit = "20", "waiting-limit": waitingLimit }) {
  const max = countOption(limit, "limit");
  const waiting = countOption(waitingLimit, "waiting-limit");
  mkdirSync(dir, { recursive: true });
  // A connection lost while it reads ends the tick busy, and the next one waits for it (network.mjs).
  const take = () => choose({ repository, dir, workflow, preview: pickOnly === "true", max, waiting });
  const chosen = unlessOffline(take, (reason) => ({ state: "busy", count: 0, reason }));
  writeJson(collectedPath(dir), chosen);
  return JSON.stringify(chosen);
}
