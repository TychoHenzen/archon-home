// Whether one queue can start a run: its health from its trigger binding,
// the fires of that trigger and the capacity Archon holds for it.

import { HOUR, shortId, hoursSince, runLine } from "./ledger-running.mjs";

// ASSUMPTION: a trigger that has not fired for three of its intervals is not
// firing at all (no schedule installed, or the machine was off).
const SILENT_INTERVALS = 3;

// The run statuses Archon gives a run that is over and holds no queue.
const ENDED = new Set(["completed", "failed", "cancelled"]);

// Archon fixes a resource's capacity the first time a fire takes a slot on it,
// and refuses every later fire that declares another number.
export const CAPACITY_CONFLICT = "resource_capacity_conflict";

// A fire Archon admitted, skipped or queued passed the capacity check, so the
// capacity it declared is the one Archon holds.
const ACCEPTED = new Set(["admitted", "skipped", "queued"]);

// ASSUMPTION: the capacity Archon holds shows in one of a binding's few newest
// fires it did not refuse; looking further costs an inspect call per fire.
const HELD_LOOKBACK = 5;

// One queue's health from its trigger binding, its newest trigger receipt, and
// Archon's live runs. `blocker` is the run a skipped receipt names, read only
// when that run is not live.
export function queueState({ queue, binding, receipt, blocker }, live, now) {
  const base = { queue, binding: binding?.name ?? null };
  if (!binding) {
    return { ...base, state: "missing", detail: `no trigger runs the ${queue} queue` };
  }
  const running = live.find((run) => run.workflow_name === binding.workflow);
  if (running) {
    const { stalled, detail } = runLine(running, now, "holds the queue");
    return { ...base, state: stalled ? "stalled" : "working", run: running.id, detail };
  }
  if (!receipt) {
    return { ...base, state: "silent", detail: "its trigger has never fired" };
  }
  const silentFor = hoursSince(receipt.receivedAt, now);
  if (binding.intervalSeconds > 0 && silentFor !== null && silentFor * HOUR > SILENT_INTERVALS * binding.intervalSeconds * 1000) {
    return { ...base, state: "silent", detail: `its trigger last fired ${Math.floor(silentFor)}h ago` };
  }
  // A fire skipped for a run that has since ended is not a stuck queue: the
  // write-off build run cac48537 ended at 11:05 on 2026-12-02 and the 11:28
  // fire started the next run, so the next fire clears it.
  if (receipt.status === "skipped" && receipt.blocker?.kind === "run" && ENDED.has(blocker?.status)) {
    return { ...base, state: "idle", detail: `run ${shortId(receipt.blocker.id)} held its last fire and has ${blocker.status}, so the next fire can start a run` };
  }
  // ASSUMPTION: a fire skipped for a run that has not ended and that Archon
  // does not list as live is held by a run nothing will finish (0b03b065 sat
  // pending for a day this way).
  if (receipt.status === "skipped" && receipt.blocker?.kind === "run") {
    const status = blocker?.status ?? "unknown";
    const since = blocker?.started_at ? `, started ${blocker.started_at}` : "";
    return {
      ...base,
      state: "blocked",
      run: receipt.blocker.id,
      detail: `every fire is skipped: run ${shortId(receipt.blocker.id)} (${status}${since}) still holds the queue, and nothing will clear it`,
    };
  }
  if (receipt.status === "rejected") {
    return { ...base, state: "blocked", detail: `Archon refused its last fire at ${receipt.receivedAt}: ${refusalOf(receipt)}` };
  }
  return { ...base, state: "idle", detail: "nothing waiting, or it starts at the next fire" };
}

// Why Archon refused a fire, in words the owner can act on.
function refusalOf({ error, resource, capacity, held }) {
  if (error !== CAPACITY_CONFLICT) {
    return `${error || "it gave no reason"}`;
  }
  const declared = capacity ?? "another number";
  if (held === null || held === undefined) {
    return `it holds ${resource} at a capacity other than the ${declared} the binding declares. Set the binding's capacity to the one the resource first ran with, or give it a new resource name.`;
  }
  return `it holds ${resource} at capacity ${held}, and the binding declares ${declared}. Set the binding's capacity to ${held}, or give it a new resource name.`;
}

// The capacity Archon holds for the binding's resource: the one a recent fire
// of the binding declared when Archon accepted it, or null when none of the
// newest such fires shows it. `inspect` reads one receipt in full.
export function heldCapacity(binding, receipts, inspect) {
  const refused = (receipt) => (receipt.refusedBindings ?? []).some((row) => row.bindingId === binding.name);
  const candidates = receipts.filter((receipt) => receipt.sourceInstanceId === binding.name && !refused(receipt)).slice(0, HELD_LOOKBACK);
  for (const receipt of candidates) {
    const entry = (inspect(receipt.id).bindings ?? []).find((row) => row.bindingId === binding.name);
    const accepted = entry?.status === "complete" && ACCEPTED.has(entry.requestStatus) && entry.intent?.resource === binding.resource;
    if (accepted && Number.isInteger(entry.intent.capacity)) {
      return entry.intent.capacity;
    }
  }
  return null;
}
