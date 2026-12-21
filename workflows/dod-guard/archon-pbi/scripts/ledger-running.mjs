// What a live run of the pipeline is doing: the step its log shows, and
// whether it still moves or has stalled.

export const HOUR = 3600 * 1000;

// ASSUMPTION: a live agent step logs a heartbeat every few minutes, even while
// it waits on a tool (the longest gap in a healthy CardCleaner build run was 17
// minutes), so half an hour with nothing in the run log means the step is hung.
const HUNG_AFTER = 0.5 * HOUR;

// ASSUMPTION: no pbi step is meant to run for hours, and a run that has gone
// that long with no commit in its worktree is not getting anywhere, even while
// it keeps logging and moving between steps. A run resumed after a long pause
// counts from its first start, so it may read as stalled until it commits.
const SPINNING_AFTER = 3 * HOUR;
const CLIP = 160;
export const shortId = (id) => String(id ?? "").slice(0, 8);
const ms = (iso) => Date.parse(iso ?? "");

export function hoursSince(iso, now) {
  const then = ms(iso);
  return Number.isNaN(then) ? null : (ms(now) - then) / HOUR;
}

function span(hours) {
  const minutes = Math.round(hours * 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function clip(text) {
  const flat = String(text ?? "").replace(/\s+/gu, " ").trim();
  return flat.length > CLIP ? `${flat.slice(0, CLIP - 3)}...` : flat;
}

// A node's id, from either a node event's `step` or a provider event's
// (`steps.root__finish`, prefixed with its loop group).
const nodeOf = (step) => String(step ?? "").split(".").at(-1);

// The queue's own pick node, which starts the root a run takes. pbi-step's
// pick runs inside the steps loop as `root__pick`, so it never matches.
const ROOT_START = "pick";

const finished = (status) => status === "completed" || status === "failed";

function openCall(step, event, at) {
  step.calls += 1;
  step.open.set(event.toolCallId, { name: event.name ?? "tool", title: clip(event.title), since: at });
}

function closeCall(step, event) {
  step.open.delete(event.toolCallId);
  step.failed += event.status === "failed" ? 1 : 0;
}

// What one provider event adds to the step it belongs to.
function noteEvent(step, event, at) {
  if (event.type === "tool_call") {
    openCall(step, event, at);
    return;
  }
  if (event.type === "tool_call_update" && finished(event.status)) {
    closeCall(step, event);
    return;
  }
  if (event.type === "agent_message_chunk") {
    step.said = clip(event.text);
  }
}

// A step that starts is the newest one, whatever it was before.
function startStep(read, node, row) {
  read.steps.delete(node);
  read.steps.set(node, { since: row.ts ?? null, calls: 0, failed: 0, said: "", open: new Map() });
  read.rootSince = node === ROOT_START ? (row.ts ?? read.rootSince) : read.rootSince;
}

function noteRow(read, row) {
  read.lastAt = row.ts ?? row.observedAt ?? read.lastAt;
  const node = nodeOf(row.step);
  if (row.type === "node_start") {
    startStep(read, node, row);
    return;
  }
  if (String(row.type).startsWith("node_")) {
    read.steps.delete(node);
    return;
  }
  if (row.type === "provider_event" && read.steps.has(node)) {
    noteEvent(read.steps.get(node), row.event ?? {}, row.observedAt ?? row.ts ?? null);
  }
}

const tally = (step) =>
  step
    ? { calls: step.calls, failed: step.failed, waiting: [...step.open.values()].at(-1) ?? null, said: step.said }
    : { calls: 0, failed: 0, waiting: null, said: "" };

// What a running run's log says its current step is doing. `rows` are the
// events of Archon's run log (its transcript_path), oldest first. `rootSince`
// is when the run's latest pick started, so the root it works now dates
// from then. A queue run takes one root (#85); one started before that took
// roots until a pick found none, each from its own pick.
export function progressOf(rows) {
  const read = { steps: new Map(), lastAt: null, rootSince: null };
  for (const row of rows) {
    noteRow(read, row);
  }
  const [name, step] = [...read.steps].at(-1) ?? [null, null];
  const { rootSince, lastAt } = read;
  return { step: name, since: step?.since ?? null, rootSince, lastAt, ...tally(step) };
}

const atLeast = (hours, limit) => hours !== null && hours * HOUR >= limit;
const recent = (hours) => hours !== null && hours * HOUR < SPINNING_AFTER;

// The reasons a running run is stalled, each null while it does not hold. A
// reason reads `where` the run is, its log's `progress`, its worktree's `tree`,
// `now` and when the run started.
function hungReason({ where, progress, now }) {
  const silent = hoursSince(progress.lastAt, now);
  if (!atLeast(silent, HUNG_AFTER)) {
    return null;
  }
  if (progress.waiting) {
    const { name, title } = progress.waiting;
    return `${where} has logged nothing for ${span(silent)}, waiting on a ${name} call that never returned: ${title}`;
  }
  return `${where} has logged nothing for ${span(silent)}${progress.said ? `; it last said: ${progress.said}` : ""}`;
}

function spinningReason({ where, progress, now }) {
  const inStep = hoursSince(progress.since, now);
  if (!atLeast(inStep, SPINNING_AFTER)) {
    return null;
  }
  const calls = `${progress.calls} tool calls with ${progress.failed} failed`;
  return `${where} has run for ${span(inStep)} without finishing, over ${calls}`;
}

// How long the run has worked on its current root: the no-commit clock runs
// from the later of the run's start and its latest pick, since a run started
// before queue runs took one root (#85) started each of its roots afresh, and
// the refine queue never commits.
const onRoot = ({ progress, now, startedAt }) =>
  [hoursSince(startedAt, now), hoursSince(progress.rootSince, now)]
    .filter((hours) => hours !== null)
    .reduce((least, hours) => (least === null || hours < least ? hours : least), null);

function commitlessReason(facts) {
  const { where, progress, tree, now } = facts;
  const ran = onRoot(facts);
  if (!tree || !atLeast(ran, SPINNING_AFTER)) {
    return null;
  }
  if (recent(hoursSince(tree.lastCommitAt, now))) {
    return null;
  }
  const what = progress.rootSince ? "the run's current root has" : "the run has";
  return `${what} gone ${span(ran)} without a commit, though ${where} is still logging`;
}

// Why a running run is stalled, or null while it moves. `progress` is
// progressOf's reading of its log; `tree` is its worktree's last commit time
// and count of uncommitted paths, or null when the worktree cannot be read;
// `startedAt` is when the run started.
export function stallOf(progress, tree, { now, startedAt = null }) {
  const where = progress.step ? `its step ${progress.step}` : "it";
  const facts = { where, progress, tree, now, startedAt };
  const why = hungReason(facts) ?? spinningReason(facts) ?? commitlessReason(facts);
  return why && `${why}${treeNote(tree, now)}`;
}

function treeNote(tree, now) {
  if (!tree) {
    return "";
  }
  const commit = hoursSince(tree.lastCommitAt, now);
  const when = commit === null ? "it has no commit" : `its last commit was ${span(commit)} ago`;
  return `. In its worktree ${when}, and ${tree.uncommitted} paths are uncommitted`;
}

function stepNote(run, now) {
  const inStep = hoursSince(run.progress?.since, now);
  return run.progress?.step && inStep !== null ? `, in step ${run.progress.step} for ${span(inStep)}` : "";
}

// A live run's line: stalled with the reason, or working and where.
export function runLine(run, now, doing) {
  return run.stall
    ? { stalled: true, detail: `run ${shortId(run.id)} ${doing} and is stalled: ${run.stall}` }
    : { stalled: false, detail: `run ${shortId(run.id)} ${doing}${stepNote(run, now)}` };
}
