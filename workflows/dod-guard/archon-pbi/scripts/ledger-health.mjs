// Whether one queue can start a run: its health from its trigger binding,
// the fires of that trigger and the capacity Archon holds for it.

import { refusalOf } from "./ledger-capacity.mjs";
import { HOUR, shortId, hoursSince, runLine } from "./ledger-running.mjs";

// ASSUMPTION: a trigger that has not fired for three of its intervals is not
// firing at all (no schedule installed, or the machine was off).
const SILENT_INTERVALS = 3;

// The run statuses Archon gives a run that is over and holds no queue.
const ENDED = new Set(["completed", "failed", "cancelled"]);

// How long ago the trigger last fired, in whole hours, when that is more than
// SILENT_INTERVALS of its intervals; otherwise null.
function overdueHours(binding, receipt, now) {
  const silentFor = hoursSince(receipt.receivedAt, now);
  const limit = SILENT_INTERVALS * binding.intervalSeconds * 1000;
  const overdue = binding.intervalSeconds > 0 && silentFor !== null && silentFor * HOUR > limit;
  return overdue ? Math.floor(silentFor) : null;
}

// A queue a run holds now.
function runningState(run, now) {
  const { stalled, detail } = runLine(run, now, "holds the queue");
  return { state: stalled ? "stalled" : "working", run: run.id, detail };
}

// The newest fire was skipped for another run. A fire skipped for a run that
// has since ended is not a stuck queue: the write-off build run cac48537 ended
// at 11:05 on 2026-12-02 and the 11:28 fire started the next run, so the next
// fire clears it.
// ASSUMPTION: a fire skipped for a run that has not ended and that Archon does
// not list as live is held by a run nothing will finish (0b03b065 sat pending
// for a day this way).
function skippedState({ blocker: { id } }, blocker) {
  if (ENDED.has(blocker?.status)) {
    const detail = `run ${shortId(id)} held its last fire and has ${blocker.status}, so the next fire can start a run`;
    return { state: "idle", detail };
  }
  const status = blocker?.status ?? "unknown";
  const since = blocker?.started_at ? `, started ${blocker.started_at}` : "";
  const holder = `run ${shortId(id)} (${status}${since})`;
  const detail = `every fire is skipped: ${holder} still holds the queue, and nothing will clear it`;
  return { state: "blocked", run: id, detail };
}

// What the newest fire says, when no run holds the queue and the trigger fires on time.
function fireState(receipt, blocker) {
  if (receipt.status === "skipped" && receipt.blocker?.kind === "run") {
    return skippedState(receipt, blocker);
  }
  if (receipt.status === "rejected") {
    return { state: "blocked", detail: `Archon refused its last fire at ${receipt.receivedAt}: ${refusalOf(receipt)}` };
  }
  return { state: "idle", detail: "nothing waiting, or it starts at the next fire" };
}

// A queue no run holds, from its trigger binding and newest trigger receipt.
function triggerState({ binding, receipt, blocker }, now) {
  if (!receipt) {
    return { state: "silent", detail: "its trigger has never fired" };
  }
  const hours = overdueHours(binding, receipt, now);
  const late = { state: "silent", detail: `its trigger last fired ${hours}h ago` };
  return hours === null ? fireState(receipt, blocker) : late;
}

// One queue's health from its trigger binding, its newest trigger receipt, and
// Archon's live runs. `blocker` is the run a skipped receipt names, read only
// when that run is not live.
export function queueState({ queue, binding, receipt, blocker }, live, now) {
  const base = { queue, binding: binding?.name ?? null };
  if (!binding) {
    return { ...base, state: "missing", detail: `no trigger runs the ${queue} queue` };
  }
  const running = live.find((run) => run.workflow_name === binding.workflow);
  const state = running ? runningState(running, now) : triggerState({ binding, receipt, blocker }, now);
  return { ...base, ...state };
}
