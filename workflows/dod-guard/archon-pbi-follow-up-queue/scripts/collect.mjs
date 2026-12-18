// pbi-follow-up-queue's collect node: finds the follow-up issues on the
// repository's Project whose result a command can show now, and queues them
// for the worker run. A follow-up is due once the issue it follows has
// closed (design decision 3 of #162), unless the queue already asked the
// owner about it, or it waits for the owner's answer on a hold.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import process from "node:process";
import { listComments, runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { classify, snapshot } from "../../archon-pbi/scripts/queue.mjs";
import { referenceOf } from "../../archon-pbi/scripts/result-follow-up.mjs";
import { busyWith, liveRuns } from "../../archon-pbi/scripts/runs.mjs";
import { tickSnapshot } from "../../archon-pbi/scripts/tick-snapshot.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { countOption } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { isNetworkFailure, unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { collectedPath, queuePath, writeJson } from "./run-files.mjs";
import { ASKED, oneLine } from "./texts.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

const DAY_MS = 86_400_000;

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// The follow-up's Project roots: open issues whose body is a follow-up
// (result-follow-up.mjs), oldest first.
export const followUpGroups = ({ groups }) =>
  groups
    .filter((group) => group.followUp && group.kind !== "complete")
    .sort((a, b) => a.rootIssueNumber - b.rootIssueNumber);

// Whole days from the followed issue's closing to `now`.
export const daysSince = (closedAt, now) => Math.max(0, Math.floor((now - Date.parse(closedAt)) / DAY_MS));

// Why a follow-up is not due, or null when it is. `followed` is the issue it
// follows and `comments` the follow-up's own comments.
function waitingReason({ number, followed, comments, reference }) {
  if (followed.state !== "CLOSED") {
    return `#${number} waits for ${reference} to close`;
  }
  if (trustedRecords(comments, ASKED).length > 0) {
    return `#${number} already asked the owner`;
  }
  if (parkedRecords(comments).length > 0) {
    return `#${number} is held on a question to the owner`;
  }
  return null;
}

// One read of the issue a follow-up follows and of the follow-up's comments.
function readFollowUp(run, { repository, number, follows, reference }) {
  const target = follows.repository ?? repository;
  const view = ["issue", "view", String(follows.number), "--repo", target, "--json", "state,closedAt"];
  const followed = ghJson(run, view, `reading ${reference}, which #${number} follows`);
  return { target, followed, comments: listComments(run, repository, number) };
}

// readFollowUp, or why it failed. A read that fails says something about this
// follow-up alone, such as a followed issue that does not exist. A lost
// connection says nothing about it, so that is thrown for unlessOffline.
function tryRead(run, args) {
  try {
    return readFollowUp(run, args);
  } catch (error) {
    if (isNetworkFailure(error)) {
      throw error;
    }
    return { failure: `#${args.number} cannot be checked, since ${oneLine(error.message)}` };
  }
}

// The follow-ups that are due and why the others are not, from one read of
// the Project's groups and one read of each follow-up's followed issue and
// comments. `run` is the gh runner, `now` the time in milliseconds. A
// follow-up whose reads fail is not due and says why, so it never stops the
// others.
export function gather(run, { repository, classified, now = Date.now() }) {
  const due = [];
  const waiting = [];
  for (const group of followUpGroups(classified)) {
    const number = group.rootIssueNumber;
    const { follows, line, command } = group.followUp;
    const reference = referenceOf(follows);
    const read = tryRead(run, { repository, number, follows, reference });
    const { target, followed, comments } = read;
    const reason = read.failure ?? waitingReason({ number, followed, comments, reference });
    if (reason !== null) {
      waiting.push(reason);
      continue;
    }
    const days = daysSince(followed.closedAt, now);
    const { closedAt } = followed;
    due.push({ issue: number, follows: reference, followedIn: target, closedAt, days, line, command });
  }
  return { due, waiting };
}

// The deciding worker reads the code as it is on the default branch now, so a
// command runs the merged fix. The worker's own worktree is detached at that
// commit with its submodules moved along, which leaves the checkout clean.
// The tick leaves this to the worker: it has no worktree to move.
export function detachAtBase(repo, run = runProcess) {
  const view = ghJson(run, ["repo", "view", "--json", "defaultBranchRef"], "reading the default branch");
  const branch = view.defaultBranchRef.name;
  git(["fetch", "-q", "origin", branch], repo);
  git(["switch", "--detach", "-q", `origin/${branch}`], repo);
  syncSubmodules(repo);
  return { branch, sha: git(["rev-parse", "HEAD"], repo) };
}

// Picks the follow-ups this run checks, up to `max`, oldest first. It reads
// the Project as the queues do and writes nothing there.
function choose({ repository, dir, workflow, preview, max, askAfterDays, now }, { live, read: readSnapshot }) {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const busy = busyWith(live(), workflow, self);
  if (busy.length > 0) {
    const ids = busy.map(({ id }) => id).join(", ");
    return { state: "busy", count: 0, reason: `${workflow} is already running (${ids})` };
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
  { repository, dir, workflow, "pick-only": pickOnly = "false", limit = "10", "ask-after-days": askAfter, now = Date.now() },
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
