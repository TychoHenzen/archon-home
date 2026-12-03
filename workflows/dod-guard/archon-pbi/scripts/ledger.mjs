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
import { awaitedOf, holdOf } from "./ask.mjs";
import { classify, readinessOf, snapshot, worktreeBranches } from "./queue.mjs";
import { ghPulls } from "./ready.mjs";
import { holderOf, queueOf, startable } from "./route.mjs";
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

// What a running run's log says its current step is doing. `rows` are the
// events of Archon's run log (its transcript_path), oldest first.
export function progressOf(rows) {
  const steps = new Map();
  let lastAt = null;
  for (const row of rows) {
    lastAt = row.ts ?? row.observedAt ?? lastAt;
    const node = nodeOf(row.step);
    if (row.type === "node_start") {
      steps.delete(node);
      steps.set(node, { since: row.ts ?? null, calls: 0, failed: 0, said: "", open: new Map() });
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
// `startedAt` is when the run started.
export function stallOf(progress, tree, now, startedAt = null) {
  const where = progress.step ? `its step ${progress.step}` : "it";
  const silent = hoursSince(progress.lastAt, now);
  const inStep = hoursSince(progress.since, now);
  const ran = hoursSince(startedAt, now);
  const commit = tree ? hoursSince(tree.lastCommitAt, now) : null;
  let why = null;
  if (silent !== null && silent * HOUR >= HUNG_AFTER) {
    why = progress.waiting
      ? `${where} has logged nothing for ${span(silent)}, waiting on a ${progress.waiting.name} call that never returned: ${progress.waiting.title}`
      : `${where} has logged nothing for ${span(silent)}${progress.said ? `; it last said: ${progress.said}` : ""}`;
  } else if (inStep !== null && inStep * HOUR >= SPINNING_AFTER) {
    why = `${where} has run for ${span(inStep)} without finishing, over ${progress.calls} tool calls with ${progress.failed} failed`;
  } else if (tree && ran !== null && ran * HOUR >= SPINNING_AFTER && (commit === null || commit * HOUR >= SPINNING_AFTER)) {
    why = `the run has gone ${span(ran)} without a commit, though ${where} is still logging`;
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
  if (at === "done") {
    return { state: "done" };
  }
  if (at === "held") {
    const parks = parkedRecords(issues.get(issue)?.comments ?? []);
    if (parks.length === 0) {
      return { state: "stuck", queue: null, detail: `held, and no queue will take it: ${group.reasons.join("; ")}` };
    }
    const asked = askingRun(live, issue);
    if (asked) {
      return { state: "asking", queue: null, run: asked.id, detail: parks[0].blocked };
    }
    // A quiet hold asks no one on purpose: reask releases it once, and a
    // root held again stays held until someone deletes the comment.
    const hold = holdOf(parks.at(-1).blocked);
    if (hold) {
      return hold.stuck
        ? { state: "stuck", queue: null, detail: `stopped twice, so the workflow stopped trying: ${hold.reason}` }
        : { state: "queued", queue: null, detail: `held once; the build queue's next run tries it again: ${hold.reason}` };
    }
    // A wait asks no one on purpose: the build queue's reask lifts it once
    // the issue it names closes.
    const wait = awaitedOf(parks.at(-1).blocked);
    return wait
      ? { state: "queued", queue: null, detail: `waits for ${wait.on} to close, then goes back to its queue: ${wait.reason}` }
      : { state: "stuck", queue: null, detail: `parked, and nothing is asking you: ${parks[0].blocked}` };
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

// Every root's row. Todo roots the build queue withholds behind an unfinished
// branch (route.mjs startable) are queued while that branch's root moves, and
// stuck while it does not.
export function issueStates(context) {
  const { groups, pullRequests } = context;
  const states = new Map(groups.map((group) => [group.rootIssueNumber, rootState(group, context)]));
  const withholding = groups.find((group) => group.unfinishedBranch);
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
    .map((group) => ({
      issue: group.rootIssueNumber,
      title: context.issues.get(group.rootIssueNumber)?.title ?? "",
      status: group.status,
      pull: openPullOf(pullRequests, group.rootIssueNumber),
      run: null,
      ...states.get(group.rootIssueNumber),
    }))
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
  const rows = issueStates({
    groups: classified.groups,
    pullRequests: annotated.pullRequests ?? [],
    readiness,
    live,
    held,
    issues,
    queues,
    now,
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.issue - b.issue);
  const done = classified.groups.length - rows.length;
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

function triggerFiles(home) {
  const dir = join(home, "triggers");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => readFileSync(join(dir, name), "utf8"))
    : [];
}

const archonJson = (args, cwd) => JSON.parse(execFileSync("archon", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));

// ASSUMPTION: a queue run writes pick.json to <output_root>/artifacts/runs/<id>/pbi/
// (pbi.mjs pickCommand), which is where Archon puts $ARTIFACTS_DIR.
function pickOf(run) {
  const path = run.output_root ? join(run.output_root, "artifacts", "runs", run.id, "pbi", "pick.json") : "";
  try {
    return path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  } catch {
    return null;
  }
}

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
    const receipts = archonJson(["trigger", "list", "--limit", "300"], cwd);
    const queues = QUEUES.map((queue) => {
      const binding = bindings.find((candidate) => candidate.queue === queue) ?? null;
      const receipt = binding ? receiptOf(binding, receipts, cwd) : null;
      const blockerId = receipt?.blocker?.kind === "run" ? receipt.blocker.id : null;
      const blocker = blockerId && !live.some((run) => run.id === blockerId) ? runRecord(blockerId, cwd) : null;
      return { queue, binding, receipt, blocker };
    });
    const porcelain = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
    // From the main checkout every worktree counts, its own included, so no
    // path is left out.
    const held = worktreeBranches(porcelain, join(dir, "none"));
    return ledger({ repository, now, live, queues, annotated, classified, readiness, held });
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
