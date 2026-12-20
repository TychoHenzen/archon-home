// Where every open issue of a repository stands, and whether each queue that
// should move it can. The pipeline promises that an open issue is always one
// of four things: worked by a live run, waiting in a queue that will pick it,
// waiting on a question the owner can see, or done. An issue that is none of
// them is stuck, and so is a queue that cannot run. This reads the same
// snapshot, classifier and pick rules the queues use, so it says what they
// would do, and it writes nothing.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { awaitedOf, holdOf } from "./parks.mjs";
import { pickOf } from "./idle.mjs";
import { classify, readinessOf, snapshot } from "./queue.mjs";
import { ghPulls } from "./open-pulls.mjs";
import { referenceOf } from "./result-follow-up.mjs";
import { holderOf, inFlightRoots, queueOf, startable } from "./route.mjs";
import { worktreeBranches } from "./worktrees.mjs";
import { flowOf } from "./spec.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

export const QUEUES = ["refine", "build", "merge", "discovery", "upkeep"];
const ISSUE_QUEUES = new Set(["refine", "build", "merge"]);
const HOUR = 3600 * 1000;
// ASSUMPTION: a trigger that has not fired for three of its intervals is not
// firing at all (no schedule installed, or the machine was off).
const SILENT_INTERVALS = 3;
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
// The run statuses Archon gives a run that is over and holds no queue.
const ENDED = new Set(["completed", "failed", "cancelled"]);
const ORDER = { stuck: 0, asking: 1, working: 2, queued: 3 };
// Archon fixes a resource's capacity the first time a fire takes a slot on it,
// and refuses every later fire that declares another number.
const CAPACITY_CONFLICT = "resource_capacity_conflict";
// A fire Archon admitted, skipped or queued passed the capacity check, so the
// capacity it declared is the one Archon holds.
const ACCEPTED = new Set(["admitted", "skipped", "queued"]);
// ASSUMPTION: the capacity Archon holds shows in one of a binding's few newest
// fires it did not refuse; looking further costs an inspect call per fire.
const HELD_LOOKBACK = 5;

const shortId = (id) => String(id ?? "").slice(0, 8);
const ms = (iso) => Date.parse(iso ?? "");

function hoursSince(iso, now) {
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

// What a running run's log says its current step is doing. `rows` are the
// events of Archon's run log (its transcript_path), oldest first. `rootSince`
// is when the run's latest pick started, so the root it works now dates
// from then. A queue run takes one root (#85); one started before that took
// roots until a pick found none, each from its own pick.
export function progressOf(rows) {
  const steps = new Map();
  let lastAt = null;
  let rootSince = null;
  for (const row of rows) {
    lastAt = row.ts ?? row.observedAt ?? lastAt;
    const node = nodeOf(row.step);
    if (row.type === "node_start") {
      steps.delete(node);
      steps.set(node, { since: row.ts ?? null, calls: 0, failed: 0, said: "", open: new Map() });
      rootSince = node === ROOT_START ? (row.ts ?? rootSince) : rootSince;
    } else if (String(row.type).startsWith("node_")) {
      steps.delete(node);
    } else if (row.type === "provider_event" && steps.has(node)) {
      const step = steps.get(node);
      const event = row.event ?? {};
      if (event.type === "tool_call") {
        step.calls += 1;
        step.open.set(event.toolCallId, { name: event.name ?? "tool", title: clip(event.title), since: row.observedAt ?? row.ts ?? null });
      } else if (event.type === "tool_call_update" && (event.status === "completed" || event.status === "failed")) {
        step.open.delete(event.toolCallId);
        step.failed += event.status === "failed" ? 1 : 0;
      } else if (event.type === "agent_message_chunk") {
        step.said = clip(event.text);
      }
    }
  }
  const [name, step] = [...steps].at(-1) ?? [null, null];
  return {
    step: name,
    since: step?.since ?? null,
    rootSince,
    lastAt,
    calls: step?.calls ?? 0,
    failed: step?.failed ?? 0,
    waiting: step ? ([...step.open.values()].at(-1) ?? null) : null,
    said: step?.said ?? "",
  };
}

// Why a running run is stalled, or null while it moves. `progress` is
// progressOf's reading of its log; `tree` is its worktree's last commit time
// and count of uncommitted paths, or null when the worktree cannot be read;
// `startedAt` is when the run started. The no-commit clock runs from the
// later of the run's start and its latest pick, since a run started before
// queue runs took one root (#85) started each of its roots afresh, and the
// refine queue never commits.
export function stallOf(progress, tree, now, startedAt = null) {
  const where = progress.step ? `its step ${progress.step}` : "it";
  const silent = hoursSince(progress.lastAt, now);
  const inStep = hoursSince(progress.since, now);
  const ran = [hoursSince(startedAt, now), hoursSince(progress.rootSince, now)]
    .filter((hours) => hours !== null)
    .reduce((least, hours) => (least === null || hours < least ? hours : least), null);
  const commit = tree ? hoursSince(tree.lastCommitAt, now) : null;
  let why = null;
  if (silent !== null && silent * HOUR >= HUNG_AFTER) {
    why = progress.waiting
      ? `${where} has logged nothing for ${span(silent)}, waiting on a ${progress.waiting.name} call that never returned: ${progress.waiting.title}`
      : `${where} has logged nothing for ${span(silent)}${progress.said ? `; it last said: ${progress.said}` : ""}`;
  } else if (inStep !== null && inStep * HOUR >= SPINNING_AFTER) {
    why = `${where} has run for ${span(inStep)} without finishing, over ${progress.calls} tool calls with ${progress.failed} failed`;
  } else if (tree && ran !== null && ran * HOUR >= SPINNING_AFTER && (commit === null || commit * HOUR >= SPINNING_AFTER)) {
    const what = progress.rootSince ? "the run's current root has" : "the run has";
    why = `${what} gone ${span(ran)} without a commit, though ${where} is still logging`;
  }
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
function runLine(run, now, doing) {
  return run.stall
    ? { stalled: true, detail: `run ${shortId(run.id)} ${doing} and is stalled: ${run.stall}` }
    : { stalled: false, detail: `run ${shortId(run.id)} ${doing}${stepNote(run, now)}` };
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

function stuckQueue(queueRow) {
  return ["missing", "blocked", "silent", "stalled"].includes(queueRow?.state);
}

// The live queue run that picked `issue`, if any. `pick` is the run's pick.json.
function workingRun(live, issue) {
  return live.find((run) => run.pick?.issue === issue && run.workflow_name.startsWith("pbi-") && run.workflow_name.endsWith("-queue"));
}

function askingRun(live, issue) {
  return live.find((run) => run.workflow_name === "pbi-ask" && String(run.inputs?.issue) === String(issue));
}

const stateOf = (issue) => String(issue?.state ?? "").toLowerCase();

const BLOCKED = /^issue #\d+ is blocked by ([\w.-]+\/[\w.-]+)#(\d+)$/u;
const SUPERSEDED = /^issue #\d+ is superseded by #(\d+)$/u;

// What a held root with no park waits for, read from the classifier's
// reasons: each issue that blocks it, and each open issue that replaces it,
// with its number when it belongs to this repository. `closed` counts the
// replacements already closed. Returns null when any reason is a hold that
// no other issue's close lifts. Until 2026-12-05 the ledger called every such
// root stuck, so a chain of blocked issues behind one running root read as
// 32 stuck issues on write-off.
// ASSUMPTION: the classifier names only open blockers, as awaitedBy in
// queue.mjs reads them.
export function waitsOf(reasons, { repository, issues }) {
  if (reasons.length === 0) {
    return null;
  }
  const on = [];
  let closed = 0;
  for (const reason of reasons) {
    const blocked = BLOCKED.exec(reason);
    const superseded = SUPERSEDED.exec(reason);
    if (blocked) {
      const here = blocked[1].toLowerCase() === String(repository ?? "").toLowerCase();
      on.push({ ref: here ? `#${blocked[2]}` : `${blocked[1]}#${blocked[2]}`, number: here ? Number(blocked[2]) : null });
    } else if (superseded && stateOf(issues.get(Number(superseded[1]))) === "closed") {
      closed += 1;
    } else if (superseded) {
      on.push({ ref: `#${superseded[1]}`, number: Number(superseded[1]) });
    } else {
      return null;
    }
  }
  return { on, closed };
}

// A held root that carries no park. One that only waits for other issues to
// close is queued; settleWaits then marks it stuck when those cannot close.
// A root whose single replacement is closed is closed by the merge queue's
// next closure plan, as CardCleaner #508 was six minutes after #550 merged.
// dod-guard's closure plan closes no root that several replacements name
// (TychoHenzen/dod-guard#1368); the queues send a root refine-spec split back
// to it (epic.mjs), so one held here was split some other way.
function heldWithoutPark(group, context) {
  const waits = waitsOf(group.reasons, context);
  if (waits === null) {
    return { state: "stuck", queue: null, detail: `held, and no queue will take it: ${group.reasons.join("; ")}` };
  }
  if (waits.on.length > 0) {
    const awaits = waits.on.map(({ number }) => number).filter(Number.isInteger);
    return { state: "queued", queue: null, detail: `waits for ${waits.on.map(({ ref }) => ref).join(", ")} to close`, awaits };
  }
  if (waits.closed === 1) {
    return { state: "queued", queue: null, detail: "the issue that replaced it is closed, so the merge queue's next closure plan closes it" };
  }
  return {
    state: "stuck",
    queue: null,
    detail:
      `the ${waits.closed} issues that replaced it are all closed, and dod-guard's closure plan closes no issue that ` +
      "several replacements name, so close it by hand",
  };
}

// A root that waits for other issues moves only once every one of them can
// close. It is stuck when one of them is stuck, or when the waits go round in
// a circle, since then none of them ever closes. Waits are settled from the
// roots that move upward, until no more roots are found to move.
// ASSUMPTION: an awaited issue that is no root here (a sub-issue, or an issue
// of another repository) moves on its own; the ledger has no row to judge it.
function settleWaits(states) {
  const waiting = [...states].filter(([, row]) => row.awaits?.length > 0);
  const moving = new Set();
  const moves = (number) => {
    const row = states.get(number);
    if (row === undefined) {
      return true;
    }
    return row.awaits?.length > 0 ? moving.has(number) : row.state !== "stuck";
  };
  let grew = true;
  while (grew) {
    grew = false;
    for (const [issue, row] of waiting) {
      if (!moving.has(issue) && row.awaits.every(moves)) {
        moving.add(issue);
        grew = true;
      }
    }
  }
  for (const [issue, row] of waiting) {
    if (!moving.has(issue)) {
      const stalled = row.awaits.filter((number) => !moves(number)).map((number) => `#${number}`);
      states.set(issue, { ...row, state: "stuck", detail: `${row.detail}, and ${stalled.join(", ")} cannot close: stuck, or waiting in a circle` });
    }
  }
}

// Open issues of the repository that are not on its Project. The queues read
// only the Project, so no queue ever sees one of these: on 2026-12-05
// CardCleaner #585 and its 17 sub-issues, and 15 dod-guard issues, sat there.
export function offProject(openIssues, items, repository) {
  const here = (name) => String(name ?? "").toLowerCase() === String(repository ?? "").toLowerCase();
  const onBoard = new Set(
    (items ?? []).filter((item) => item.contentType === "Issue" && here(item.content?.repository)).map((item) => item.content.number),
  );
  return (openIssues ?? [])
    .filter(({ number }) => !onBoard.has(number))
    .map(({ number, title }) => ({
      issue: number,
      title: title ?? "",
      status: null,
      pull: null,
      run: null,
      state: "stuck",
      queue: null,
      detail: "open, but not on the repository's GitHub Project, so no queue sees it",
    }));
}

// What a root that carries a park waits for. `parks` are its park comments and
// `asked` the live pbi-ask run that holds its question, if any. A root may be
// asked about with no park left, when the owner deleted the comment by hand
// while the question still waits in Archon.
function parkedState(parks, asked) {
  if (asked) {
    const detail = parks[0]?.blocked ?? "a question to you waits in Archon";
    return { state: "asking", queue: null, run: asked.id, detail };
  }
  // A quiet hold asks no one on purpose: reask releases it once, and a
  // root held again stays held until someone deletes the comment.
  const hold = holdOf(parks.at(-1).blocked);
  if (hold) {
    return hold.stuck
      ? {
          state: "stuck",
          queue: null,
          detail: `stopped again after its retry, so the workflow stopped trying: ${hold.reason}`,
        }
      : { state: "queued", queue: null, detail: `held; the build queue's next run tries it again: ${hold.reason}` };
  }
  // A wait asks no one on purpose: the build queue's reask lifts it once
  // the issue it names closes.
  const wait = awaitedOf(parks.at(-1).blocked);
  if (wait) {
    return {
      state: "queued",
      queue: null,
      detail: `waits for ${wait.on} to close, then goes back to its queue: ${wait.reason}`,
    };
  }
  return { state: "stuck", queue: null, detail: `parked, and nothing is asking you: ${parks[0].blocked}` };
}

// A follow-up changes no code, so none of the issue queues takes it; the
// follow-up queue runs its command each day once the issue it follows has
// closed. When that queue asks the owner, it parks the follow-up on the
// question and checks it no more, so a follow-up with a park, or one that a
// pbi-ask run asks about, reads like any other root parked on a question.
function followUpState(group, { live, issues }) {
  const issue = group.rootIssueNumber;
  const parks = parkedRecords(issues.get(issue)?.comments ?? []);
  const asked = askingRun(live, issue);
  if (parks.length > 0 || asked) {
    return parkedState(parks, asked);
  }
  const follows = referenceOf(group.followUp.follows);
  const detail = `a follow-up of ${follows}: pbi-follow-up-queue checks its result once ${follows} has closed`;
  return { state: "queued", queue: null, detail };
}

// What happens to one root, before the build queue's rule that Todo roots wait
// behind an unfinished branch, which needs the other roots' answers first.
function rootState(group, context) {
  const { readiness, live, held, issues, queues, now } = context;
  const issue = group.rootIssueNumber;
  const run = workingRun(live, issue);
  if (run) {
    const { stalled, detail } = runLine(run, now, "took it");
    return { state: stalled ? "stuck" : "working", queue: run.workflow_name, run: run.id, detail };
  }
  const at = queueOf(group, readiness.get(issue)?.ready === true);
  // A closed root needs nothing from any queue, even while the classifier
  // still holds it for missing delivery evidence (write-off #64 and dod-guard
  // #1270, both closed as completed, read as stuck before 2026-12-05).
  if (at === "done" || stateOf(issues.get(issue)) === "closed") {
    return { state: "done" };
  }
  if (at === "held") {
    const parks = parkedRecords(issues.get(issue)?.comments ?? []);
    return parks.length === 0 ? heldWithoutPark(group, context) : parkedState(parks, askingRun(live, issue));
  }
  if (at === "follow-up") {
    return followUpState(group, context);
  }
  if (!ISSUE_QUEUES.has(at)) {
    return { state: "stuck", queue: null, detail: `its Project status is ${group.status}, which no queue takes` };
  }
  const queueRow = queues.find((row) => row.queue === at);
  if (stuckQueue(queueRow)) {
    return { state: "stuck", queue: at, detail: `the ${at} queue cannot run: ${queueRow.detail}` };
  }
  const holder = holderOf(held, group);
  if (holder) {
    const [branch, path] = holder;
    const owner = live.find((liveRun) => liveRun.working_path && samePath(liveRun.working_path, path));
    if (!owner) {
      return { state: "stuck", queue: at, detail: `its branch ${branch} is checked out in ${path}, which no live run uses` };
    }
    const { stalled, detail } = runLine(owner, now, "has its branch checked out");
    return { state: stalled ? "stuck" : "working", queue: owner.workflow_name, run: owner.id, detail };
  }
  return { state: "queued", queue: at, detail: `waits for the ${at} queue` };
}

const samePath = (a, b) => a.replace(/[\\/]+/gu, "/").toLowerCase() === b.replace(/[\\/]+/gu, "/").toLowerCase();

function openPullOf(pullRequests, issue) {
  return pullRequests.find((pull) => pull.state === "open" && pull.head?.ref?.startsWith(`codex/${issue}-`))?.number ?? null;
}

// Every root's row. Todo roots the build queue withholds behind a root in
// flight (route.mjs startable) are queued while that root moves, and stuck
// while it does not.
export function issueStates(context) {
  const { groups, pullRequests } = context;
  const states = new Map(groups.map((group) => [group.rootIssueNumber, rootState(group, context)]));
  settleWaits(states);
  const [withholding] = inFlightRoots(groups);
  for (const group of groups) {
    const row = states.get(group.rootIssueNumber);
    if (row.state !== "queued" || row.queue !== "build" || startable("build", groups)(group)) {
      continue;
    }
    const blocker = withholding.rootIssueNumber;
    const stuck = states.get(blocker)?.state === "stuck";
    states.set(group.rootIssueNumber, {
      ...row,
      state: stuck ? "stuck" : "queued",
      detail: stuck
        ? `waits behind #${blocker}'s unfinished branch, and #${blocker} is stuck`
        : `waits for the build queue, after #${blocker}'s unfinished branch`,
    });
  }
  return groups
    .map((group) => {
      const { awaits, ...state } = states.get(group.rootIssueNumber);
      return {
        issue: group.rootIssueNumber,
        title: context.issues.get(group.rootIssueNumber)?.title ?? "",
        status: group.status,
        pull: openPullOf(pullRequests, group.rootIssueNumber),
        run: null,
        ...state,
      };
    })
    .filter((row) => row.state !== "done");
}

// Pull requests no issue owns: no queue reviews or merges them.
export function unownedPulls(unlinked) {
  return (unlinked ?? []).map(({ number, headRef }) => ({
    number,
    headRef,
    detail: "no issue owns it, so no queue will review or merge it",
  }));
}

export function ledger(inputs) {
  const { repository, now, queues: queueInputs, annotated, classified, readiness, held } = inputs;
  const live = inputs.live.map((run) => ({ ...run, stall: run.progress ? stallOf(run.progress, run.tree ?? null, now, run.started_at) : null }));
  const queues = queueInputs.map((input) => queueState(input, live, now));
  const issues = new Map((annotated.issues ?? []).map((issue) => [issue.number, issue]));
  const roots = issueStates({
    groups: classified.groups,
    pullRequests: annotated.pullRequests ?? [],
    readiness,
    live,
    held,
    issues,
    queues,
    now,
    repository,
  });
  const done = classified.groups.length - roots.length;
  const rows = [...roots, ...offProject(inputs.openIssues, annotated.items, repository)].sort(
    (a, b) => ORDER[a.state] - ORDER[b.state] || a.issue - b.issue,
  );
  const counts = { stuck: 0, asking: 0, working: 0, queued: 0, done };
  for (const row of rows) {
    counts[row.state] += 1;
  }
  return { repository, at: now, queues, issues: rows, pulls: unownedPulls(annotated.unlinkedPullRequests), counts };
}

// archon-home's root: this file sits in workflows/dod-guard/archon-pbi/scripts.
const HOME = fileURLToPath(new URL("../../../../", import.meta.url));
const RESOURCE = /^pbi:github\.com\/([^:]+):([a-z]+)$/u;

// The pbi trigger bindings of `repository`, one per queue. `flow` is the
// queue's flow input, "" when the binding leaves it to the default.
export function bindingsOf(files, repository) {
  const found = [];
  for (const text of files) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const match = RESOURCE.exec(parsed?.binding?.resource ?? "");
    if (match && match[1] === repository) {
      found.push({
        queue: match[2],
        name: parsed.binding.bindingId,
        workflow: parsed.binding.launch?.workflowName ?? `pbi-${match[2]}-queue`,
        cwd: parsed.binding.launch?.cwd ?? "",
        intervalSeconds: Number(parsed.schedule?.intervalSeconds ?? 0),
        resource: parsed.binding.resource,
        flow: String(parsed.binding.launch?.inputs?.flow ?? ""),
      });
    }
  }
  return found;
}

// The binding that shows whether `queue` can start a run: its own, which is
// also the one a timer fires, or the repository's dispatch binding once the
// repository starts its queues from a dispatch run. The dispatch run fires a
// queue's own binding only when the queue has work, or once an hour, so that
// binding's own newest fire says nothing about whether the queue can start.
// `binding` carries the queue's name and workflow with the dispatch binding's
// interval, and `driver` is the binding whose receipts to read.
export function triggerOf(bindings, queue) {
  const own = bindings.find((candidate) => candidate.queue === queue) ?? null;
  const dispatch = bindings.find((candidate) => candidate.workflow === "pbi-dispatch") ?? null;
  if (!own || !dispatch) {
    return { binding: own, driver: own };
  }
  return { binding: { ...own, intervalSeconds: dispatch.intervalSeconds }, driver: dispatch };
}

function triggerFiles(home) {
  const dir = join(home, "triggers");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => readFileSync(join(dir, name), "utf8"))
    : [];
}

const archonJson = (args, cwd) => JSON.parse(execFileSync("archon", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));

// The run's log, one event per line, from the path Archon records for it.
function logOf(id, cwd) {
  let path;
  try {
    path = archonJson(["workflow", "get", id, "--json"], cwd).transcript_path;
  } catch {
    return [];
  }
  if (!path || !existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line.trim() ? [JSON.parse(line)] : [];
      } catch {
        return [];
      }
    });
}

function treeOf(path) {
  if (!path || !existsSync(path)) {
    return null;
  }
  const git = (args) => execFileSync("git", args, { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    return {
      lastCommitAt: git(["log", "-1", "--format=%cI"]).trim() || null,
      uncommitted: git(["status", "--porcelain"]).split("\n").filter(Boolean).length,
    };
  } catch {
    return null;
  }
}

// Archon's live runs. A queue run also carries its pick, what its log says
// its step is doing, and the state of its worktree.
function liveOf(cwd) {
  return archonJson(["workflow", "status", "--json"], cwd).runs.map((run) => {
    const queued = run.workflow_name.endsWith("-queue");
    return {
      id: run.id,
      workflow_name: run.workflow_name,
      status: run.status,
      started_at: run.started_at,
      working_path: run.working_path,
      inputs: run.metadata?.inputs ?? {},
      pick: queued ? pickOf(run) : null,
      progress: queued ? progressOf(logOf(run.id, cwd)) : null,
      tree: queued ? treeOf(run.working_path) : null,
    };
  });
}

function receiptOf(binding, receipts, cwd) {
  const newest = receipts.find((receipt) => receipt.sourceInstanceId === binding.name);
  if (!newest) {
    return null;
  }
  const inspect = (id) => archonJson(["trigger", "inspect", id], cwd);
  const entry = (inspect(newest.id).bindings ?? []).find((row) => row.bindingId === binding.name) ?? {};
  const status = entry.disposition?.status ?? entry.status ?? "";
  const receipt = { receivedAt: newest.receivedAt, status, blocker: entry.disposition?.blocker ?? null };
  if (status !== "rejected") {
    return receipt;
  }
  const error = entry.error ?? null;
  const held = error === CAPACITY_CONFLICT ? heldCapacity(binding, receipts, inspect) : null;
  return { ...receipt, error, resource: entry.intent?.resource ?? binding.resource, capacity: entry.intent?.capacity ?? null, held };
}

function runRecord(id, cwd) {
  try {
    const run = archonJson(["workflow", "get", id, "--json"], cwd);
    return { status: run.status, started_at: run.started_at };
  } catch {
    return null;
  }
}

// Reads everything the ledger needs. It takes the snapshot the queues take,
// without the merge queue's closure writes, in a folder of its own.
export function readLedger({ repository, home = HOME, now = new Date().toISOString() }) {
  const bindings = bindingsOf(triggerFiles(home), repository);
  const cwd = bindings.find((binding) => binding.cwd && existsSync(binding.cwd))?.cwd;
  if (!cwd) {
    throw new Error(`no pbi trigger binding for ${repository} names a checkout that exists`);
  }
  const dir = mkdtempSync(join(tmpdir(), "pbi-ledger-"));
  try {
    const annotated = snapshot({ queue: "build", repository, dir, apply: false });
    // The ledger reads the build queue's snapshot, so it classifies the way
    // the build queue does: with its flow, which says whether a spec body is
    // ready for build, and the repository, which decides the spec's build.
    const flow = flowOf(bindings.find((binding) => binding.queue === "build")?.flow);
    const classified = classify(annotated, { flow, repository });
    const readiness = readinessOf(classified, ghPulls(repository));
    const live = liveOf(cwd);
    // 1000 is the most Archon lists. The three repositories' half-hourly
    // queues fill 300 receipts in about 33 hours, so on 2026-12-05 a daily
    // binding whose last fire was a day and a half old read as silent.
    const receipts = archonJson(["trigger", "list", "--limit", "1000"], cwd);
    // Three queues that one dispatch binding starts read its receipt once.
    const received = new Map();
    const receiptFor = (driver) => {
      if (!received.has(driver.name)) {
        received.set(driver.name, receiptOf(driver, receipts, cwd));
      }
      return received.get(driver.name);
    };
    const queues = QUEUES.map((queue) => {
      const { binding, driver } = triggerOf(bindings, queue);
      const receipt = driver ? receiptFor(driver) : null;
      const blockerId = receipt?.blocker?.kind === "run" ? receipt.blocker.id : null;
      const blocker = blockerId && !live.some((run) => run.id === blockerId) ? runRecord(blockerId, cwd) : null;
      return { queue, binding, receipt, blocker };
    });
    const porcelain = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
    // From the main checkout every worktree counts, its own included, so no
    // path is left out.
    const held = worktreeBranches(porcelain, join(dir, "none"));
    const listed = ["issue", "list", "--repo", repository, "--state", "open", "--limit", "1000", "--json", "number,title"];
    const openIssues = JSON.parse(execFileSync("gh", listed, { encoding: "utf8", maxBuffer: 1 << 26 }));
    return ledger({ repository, now, live, queues, annotated, classified, readiness, held, openIssues });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._][A-Za-z0-9._-]*$/u;

runCli({
  url: import.meta.url,
  name: "ledger.mjs",
  commands: {
    read: ({ repository }) => {
      if (!REPOSITORY.test(repository ?? "")) {
        throw new Error("--repository must be owner/name");
      }
      return JSON.stringify(readLedger({ repository }));
    },
  },
});
