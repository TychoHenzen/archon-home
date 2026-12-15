// Which stages a dispatch run starts. Nothing here reads GitHub or starts a
// process: `preview` is the seam dispatch.mjs fills in.
//
// A stage with gate "pick" starts when its own pick, run with
// --pick-only=true, finds a root. That pick is the one the stage's tick runs,
// so the two cannot disagree about what work is, and the first one that
// reads the whole Project saves the snapshot the others reuse
// (pick-queue.mjs). A preview that fails starts the stage anyway, because the
// stage's own tick will decide again, and a gate that stalls the pipeline
// costs more than a tick that finds nothing.
//
// A queue's tick also does work that no pick shows: the build queue's reask
// sweep of parks whose question reaches nobody, the merge queue's closure plan
// and its dependabot merges, and the idle alert that tells the owner a queue
// has held ready work back. So a "pick" stage that found no root still starts
// once an hour, and every one of those duties waits at most that long.
//
// A stage with gate "interval" starts when the interval of its binding has
// passed since the dispatch run last started it.

// ASSUMPTION: a dispatch run fires every 15 minutes, so a stage counts as due
// 5 minutes early. Without the slack a daily stage would start at the first
// run after 24 hours and drift by up to 15 minutes each day.
export const SLACK_MS = 5 * 60_000;

// ASSUMPTION: an hour is as long as the idle-tick duties above may wait. The
// queue timers ran them every 15 to 30 minutes, and the saved Project
// snapshot is trusted for two hours (unchanged.mjs MAX_AGE_MS), so a duty an
// hour late is still inside what the queues already tolerate.
export const HEARTBEAT_MS = 60 * 60_000;

const oneLine = (text) => String(text).replace(/\s+/gu, " ").trim().slice(0, 240);
const fire = (reason) => ({ action: "fire", reason });
const skip = (reason) => ({ action: "skip", reason });

function minutes(ms) {
  const whole = Math.round(ms / 60_000);
  return whole >= 120 ? `${Math.round(whole / 60)} hours` : `${whole} minutes`;
}

// The time since the dispatch run last started the stage, or null for a stage
// it has not started before (or whose record does not read, or lies ahead).
function ageOf(record, now) {
  const started = Date.parse(record?.at ?? "");
  return Number.isNaN(started) || started > now ? null : now - started;
}

// `record` is { at } from the dispatch record, or undefined.
export function intervalDecision(stage, record, now) {
  if (!stage.intervalSeconds) {
    return skip("its binding has no schedule interval, so only a fire by hand starts it");
  }
  const age = ageOf(record, now);
  const interval = stage.intervalSeconds * 1000;
  if (age === null) {
    // ASSUMPTION: a stage the run has never started waits one interval from now
    // instead of starting at once, so installing the dispatch run, or losing its
    // record, does not start every agent stage of the repository together.
    return { action: "wait", reason: `first seen: it starts in ${minutes(interval)}` };
  }
  if (age >= interval - SLACK_MS) {
    return fire(`last started ${minutes(age)} ago, and its interval is ${minutes(interval)}`);
  }
  return skip(`started ${minutes(age)} ago, and its interval is ${minutes(interval)}`);
}

// `preview(stage)` is the stage's pick-only pick, { state, issue, reason }.
export function pickDecision(stage, record, { preview, now }) {
  let said;
  try {
    said = preview(stage);
  } catch (error) {
    return fire(`its preview pick failed (${oneLine(error.message)}), so the stage decides`);
  }
  if (said.state === "preview") {
    return fire(`#${said.issue} waits for it`);
  }
  if (said.state === "busy") {
    return skip(`busy: ${oneLine(said.reason)}`);
  }
  if (said.state !== "idle") {
    return fire(`its preview pick answered ${oneLine(said.state)}, so the stage decides`);
  }
  const age = ageOf(record, now);
  if (age === null || age >= HEARTBEAT_MS - SLACK_MS) {
    const since = age === null ? "it has not started before" : `it last started ${minutes(age)} ago`;
    return fire(`no root waits, and ${since}, so it starts to run the duties of an idle tick`);
  }
  return skip(`idle: ${oneLine(said.reason)}`);
}

// The decision for each stage, in order, and the stages whose first sight the
// record must keep: { decisions: [{ stage, id, file, action, reason }], remember }.
export function planStages({ stages, state, now, preview }) {
  const decisions = stages.map((stage) => {
    const record = state.stages[stage.name];
    const chosen =
      stage.gate === "pick"
        ? pickDecision(stage, record, { preview, now })
        : intervalDecision(stage, record, now);
    return { stage: stage.name, id: stage.id, file: stage.file, ...chosen };
  });
  const remember = decisions.filter(({ action }) => action === "wait").map(({ stage }) => stage);
  return { decisions, remember };
}
