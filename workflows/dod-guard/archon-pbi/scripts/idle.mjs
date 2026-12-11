// The alert for a build queue that keeps holding ready work back. The build
// queue starts no Todo root while a root is in flight (route.mjs startable),
// and nothing in that rule proves the hold can end. The merge gate holds
// Todo roots back too, but it opens when the merge queue merges a root, and
// ledger.mjs reports a merge queue that cannot run, so it raises no alert.
// The in-flight hold wedged three times: behind a root whose own blocker
// could not start, behind one the refine queue could not reach, and on
// 2026-12-06 behind two closed dod-guard issues, where nine ready Todo roots
// waited 15 hours until the owner noticed. Each cause got its own fix. This
// catches the next one whatever causes it: once every build tick for
// ALERT_AFTER_MS has held ready Todo roots back, the tick starts a
// pbi-queue-alert run, which waits in Archon's attention queue until the
// owner has seen it. It releases nothing: the hold is there so that new work
// never buries half-built work, and only the owner can tell which this is.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { liveRuns, mainCheckout, recentRuns, startRun, statusRuns } from "./ask.mjs";

export const ALERT_WORKFLOW = "pbi-queue-alert";
const HOUR = 3600 * 1000;
// ASSUMPTION: an in-flight hold that ends on its own ends within two hours,
// which is four build ticks at the queues' 30 minutes. A root in flight that
// waits for the owner's answer holds longer and raises this too; its
// question is in the attention queue beside the alert, and the alert's
// reason names it.
export const ALERT_AFTER_MS = 2 * HOUR;
const LIVE = new Set(["running", "pending", "paused"]);
// A pick that says nothing about the queue's work: a pick-only run that
// named a root, and a tick another live run or a short API budget kept out.
const SILENT = new Set(["preview", "busy"]);

// ASSUMPTION: a queue run writes pick.json to <output_root>/artifacts/runs/<id>/pbi/
// (pbi.mjs pickCommand), which is where Archon puts $ARTIFACTS_DIR.
export function pickOf(run) {
  const path = run.output_root ? join(run.output_root, "artifacts", "runs", run.id, "pbi", "pick.json") : "";
  try {
    return path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  } catch {
    return null;
  }
}

const heldBack = (pick) => pick?.state === "idle" && pick.waiting > 0;

// When the unbroken row of `workflow` runs that held ready work back began:
// the last pick of the oldest one, or null when the newest run that says
// anything did not hold work back. `runs` is newest first and `read` gives a
// run's pick.json, which holds the run's last pick. A live run has no say,
// since it is this tick. A run that failed or was cancelled counts by the
// pick it saved: one that took a root and failed in a later step still
// started work, and one that saved no pick is passed over. A run takes roots
// until a pick finds none, so one whose last pick held work back after it
// took a root (`earlier`) worked until that pick, and the row starts there.
// A pick.json from before picks were timed counts from the run's start.
export function heldBackSince(runs, workflow, read = pickOf) {
  let since = null;
  for (const run of runs) {
    if (run.workflow_name !== workflow || LIVE.has(run.status)) {
      continue;
    }
    const pick = read(run);
    if (!pick || SILENT.has(pick.state)) {
      continue;
    }
    if (!heldBack(pick)) {
      break;
    }
    since = pick.at ?? run.started_at;
    if (pick.earlier?.length > 0) {
      break;
    }
  }
  return since;
}

// Whether the owner has this alert already: a pbi-queue-alert run for the
// queue is still waiting to be seen, or the owner marked one as seen that
// started since the hold began. An alert run that failed or that Archon
// cancelled reached nobody, so the next tick starts another.
export function alerted(runs, { repository, queue }, since) {
  return runs.some(
    (run) =>
      run.workflow_name === ALERT_WORKFLOW &&
      run.metadata?.inputs?.repository === repository &&
      run.metadata?.inputs?.queue === queue &&
      (LIVE.has(run.status) || (run.status === "completed" && Date.parse(run.started_at) >= Date.parse(since))),
  );
}

// What the owner reads in Archon. `reason` is the pick's, which names the
// root or the gate that holds the work back, and `holder` is the first root
// in flight (route.mjs pickRoot), absent on a pick saved before picks named
// it. The text is three paragraphs, because the console shows a message's
// first paragraph as its headline and folds the rest: as one paragraph, the
// headline of write-off's alert on 2026-12-11 ended before why #141 waited.
export function alertText({ repository, queue, waiting, since, now, reason, holder }) {
  const hours = Math.floor((now - Date.parse(since)) / HOUR);
  const who = holder ? `, because #${holder} has a half-built branch and is stopped` : "";
  return [
    `The ${queue} queue of ${repository} has started no new issue for ${hours} hours${who}. ` +
      `${waiting} Todo issues are ready for it.`,
    `Every run in that time said: ${reason}`,
    "The queue releases nothing on its own. Mark this as seen once you have looked; " +
      "it comes back after a few hours if the queue is still held.",
  ].join("\n\n");
}

const DEPS = { main: mainCheckout, runs: statusRuns, recent: recentRuns, read: pickOf, start: startRun, now: Date.now };

// Starts the alert when this tick held ready work back and so did every tick
// for ALERT_AFTER_MS before it, unless the owner has the alert already.
// Returns the alert's text, or "" when it started none. `picked` is this
// tick's pick. A pick that follows roots this run took (`earlier`) starts
// the row itself, since the run worked until that pick, and heldBackSince
// passes over this live run and would read the row from before that work.
// ASSUMPTION: Archon's latest 50 runs of a project (ask.mjs recentRuns) reach
// back about eight hours, since three queues tick every 30 minutes. An alert
// the owner marked as seen leaves that list after about that long, and a hold
// that is still on then raises it again, which is the reminder wanted.
export function idleAlert({ queue, workflow, repository, picked, cwd }, deps = DEPS) {
  if (!heldBack(picked) || picked.earlier?.length > 0) {
    return "";
  }
  const folder = deps.main(cwd);
  const recent = deps.recent(folder);
  const since = heldBackSince(recent, workflow, deps.read);
  const now = deps.now();
  if (since === null || now - Date.parse(since) < ALERT_AFTER_MS) {
    return "";
  }
  const seen = new Set(recent.map(({ id }) => id));
  const runs = [...recent, ...liveRuns(deps.runs(folder), recent).filter(({ id }) => !seen.has(id))];
  if (alerted(runs, { repository, queue }, since)) {
    return "";
  }
  const { waiting, reason, holder } = picked;
  const message = alertText({ repository, queue, waiting, since, now, reason, holder });
  deps.start(ALERT_WORKFLOW, [`repository=${repository}`, `queue=${queue}`, `message=${message}`], folder);
  return message;
}

// pbi-queue-alert's first node. Its wait node reads node outputs, and a
// top-level input reaches only the environment.
function textCommand({ message }) {
  const text = String(message ?? "").trim();
  if (!text) {
    throw new Error(`${ALERT_WORKFLOW} was started without a message`);
  }
  return JSON.stringify({ text });
}

runCli({ url: import.meta.url, name: "idle.mjs", commands: { text: textCommand } });
