// daily-review's script nodes. collect reads what Archon ran in the last day,
// the failed runs nothing has picked up, every parked issue on the bound
// repositories and every trigger binding, into digest.json. One fresh session
// reads the digest and writes decisions.json. apply checks each action in it
// against the digest (decisions.mjs) and against live state just before its
// write, refuses one that is wrong or no longer holds, and makes the rest.
// report reads the files, so it also reports a run whose nodes failed.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { listComments, processRunner, runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { OUT_OF_TIME } from "../../archon-pbi/scripts/deadline.mjs";
import { busyWith, LIVE } from "../../archon-pbi/scripts/queue.mjs";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { createIssue, ghJson, inBacklog, linkedProject, pbiIssue, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { LOW_BUDGET } from "../../archon-shared/scripts/gh-budget.mjs";
import { READS_FILE, readTally } from "../../archon-shared/scripts/gh-tally.mjs";
import { LOW_MEMORY } from "../../archon-shared/scripts/memory.mjs";
import { keepReason, runGit, samePath } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import {
  actionProblems,
  failedRunOf,
  positive,
  REPOSITORY,
  shapeProblems,
  text,
} from "./decisions.mjs";
import {
  bindingOf,
  depth,
  idleOf,
  issueOf,
  says,
  topNodes,
} from "./run-nodes.mjs";
import { supersededBy } from "./supersede.mjs";
import { isTransient } from "./transient.mjs";
import { isWorkflowRecord } from "./workflow-record.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");
const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const WORKFLOW = "daily-review";
const TRIGGERS = join(homedir(), ".archon", "triggers");
const PACK_DIR = fileURLToPath(new URL("../..", import.meta.url));
// The listing has no date filter, only a row count. collect reads this many of
// the newest runs first, which is the whole window on a quiet day, and while
// the oldest run read still began inside the window it reads again with room
// for the rest of the window (runsOfWindow). It stops at RUN_CEILING and says
// in the digest that the window held more.
// ASSUMPTION: a day holds well under RUN_CEILING runs (515 on this machine,
// and 2852 in a 168-hour window, measured 2026-12-13), so every window collect
// accepts fits. A verbose listing costs about 36 KB a run and 5 to 60 ms a
// run, by how busy the machine is, so a read of RUN_CEILING runs and the one
// before it keep collect inside its node's five-minute timeout.
const FIRST_READ = 400;
const RUN_CEILING = 4000;
// A read is sized to the rate of the one before, plus this share for a busier
// stretch earlier in the window, and always grows by at least GROWTH.
const ROOM = 1.2;
const GROWTH = 1.25;
const OPEN_LIMIT = 200;
// RUN_CEILING verbose runs print about 150 MB, past processRunner's usual
// 64 MiB, and a reply cut off at the buffer is not JSON.
const listingRun = processRunner({ maxBuffer: 1024 * 1024 * 1024 });
const HOUR_MS = 3_600_000;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// A tick a queue skipped for a low GitHub API budget reads as idle, or, when
// the budget ran low mid-run, as a run that stopped. A binding that skips
// often is short of budget, not of work, so those ticks are counted apart.
// close prints its output indented, so a space may follow the colon. A
// queue's report names a pick that took no root by its state first, as
// "busy: GitHub's API budget is low ...".
const SHORT_BUDGET = new RegExp(`"reason":\\s*"(?:busy: )?${LOW_BUDGET}`, "u");
// A tick a queue skipped because the machine was low on memory (memory.mjs)
// reads the same way, and is counted apart for the same reason.
const SHORT_MEMORY = new RegExp(`"reason":\\s*"(?:busy: )?${LOW_MEMORY}`, "u");
// So is a tick whose pick ran out of its own time limit (deadline.mjs) before
// it finished reading the Project: its machine was too busy, not idle.
const SLOW_PICK = new RegExp(`"reason":\\s*"(?:busy: )?${OUT_OF_TIME}`, "u");
const REMOTE = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u;
const REFERENCE = /(?:#|\b(?:PR|pull request|issue)\s+#?)(\d+)\b/giu;

const files = {
  digest: (dir) => join(dir, "digest.json"),
  collected: (dir) => join(dir, "collected.json"),
  decisions: (dir) => join(dir, "decisions.json"),
  applied: (dir) => join(dir, "applied.json"),
};
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const clip = (value, max) => {
  const whole = String(value ?? "").trim();
  return whole.length > max ? `${whole.slice(0, max)}...` : whole;
};
const minutes = (ms) => Math.round(ms / 6000) / 10;

// --- Runs ---

// The deepest failed node names the cause: a parent node fails because a
// node inside it did. A run with no failed node has its own error name the
// cause. Archon fails such a run either while it is still preparing it,
// before any node started (a base branch it could not read), or after its
// nodes ran (an executor that exited without finalizing the run), so
// nodeStarted says which.
// ASSUMPTION: the listing's metadata.error is the run record's error, the
// text `archon workflow get` shows as terminal_record.error. In Archon 0.18
// every failed run carries it, those with no failed node too, so collect
// needs no second read per run.
// ASSUMPTION: a node past pending, skipped ones too, means Archon was
// already running the run's nodes. A run failed while being prepared lists
// no nodes at all in Archon 0.18.
export function failureOf(run) {
  const nodes = run.nodes ?? [];
  const nodeStarted = nodes.some(({ state }) => state !== "pending");
  const failed = nodes.filter(({ state }) => state === "failed");
  const node = failed.reduce((best, next) => (best && depth(best.nodeId) >= depth(next.nodeId) ? best : next), null);
  if (node) return { node: node.nodeId, error: clip(node.error ?? node.outputPreview, 600), nodeStarted };
  return { node: null, error: clip(run.metadata?.error, 600), nodeStarted };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// What an agent node cost, as its provider reported it. Archon marks a node
// with no reported cost (a script, a skipped node) as "unavailable".
const costOf = (node) => {
  const cost = node.execution?.spend?.costUsd;
  return cost?.source === "provider" && Number.isFinite(cost.value) ? cost.value : 0;
};
const dollars = (usd) => Math.round(usd * 100) / 100;
// A wait node's time is how long a person took to answer, not work.
const waits = (node) => node.execution?.node?.kind === "wait";

const childOf = (id, parent) => id.startsWith(`${parent}.`) && depth(id) === depth(parent) + 1;

// A loop node reports the cost of every pass ("accounting": "aggregate"),
// while its children keep only their last pass: a verify loop reported $8.63
// over children that showed $0.30. So a run costs what its top-level nodes
// report, and summing every node would count a loop's cost twice.
const runCost = (run) => topNodes(run).reduce((sum, node) => sum + costOf(node), 0);

// The nodes that cost or took the most across the runs, so a costly or slow
// stage shows. A leaf keeps its own time and cost. A parent's time is its
// children's, so a parent is listed only for the cost its children do not
// show, with no minutes. Wait nodes are left out.
function heaviestNodes(runs, top = 5) {
  const nodes = new Map();
  for (const run of runs) {
    for (const node of run.nodes ?? []) {
      const ms = Number.isFinite(node.durationMs) ? node.durationMs : 0;
      if (waits(node) || (ms === 0 && costOf(node) === 0)) continue;
      const entry = nodes.get(node.nodeId) ?? { node: node.nodeId, runs: 0, totalMs: 0, costUsd: 0, failed: 0 };
      entry.runs += 1;
      entry.totalMs += ms;
      entry.costUsd += costOf(node);
      entry.failed += node.state === "failed" ? 1 : 0;
      nodes.set(node.nodeId, entry);
    }
  }
  const entries = [...nodes.values()];
  return entries
    .flatMap((entry) => {
      const children = entries.filter(({ node }) => childOf(node, entry.node));
      if (children.length === 0) return [entry];
      const unsplit = entry.costUsd - children.reduce((sum, child) => sum + child.costUsd, 0);
      return unsplit >= 0.01 ? [{ ...entry, costUsd: unsplit, totalMs: null }] : [];
    })
    .sort((a, b) => b.costUsd - a.costUsd || (b.totalMs ?? 0) - (a.totalMs ?? 0))
    .slice(0, top)
    .map(({ node, runs: count, totalMs, costUsd, failed }) => ({
      node,
      runs: count,
      totalMinutes: totalMs === null ? null : minutes(totalMs),
      costUsd: dollars(costUsd),
      failed,
    }));
}

// The lines a run's scripts left in its reads file (gh-tally.mjs), under its
// artifacts folder, or null when it left none.
export function readsOf(run) {
  return run.output_root ? readTally(join(run.output_root, "artifacts", "runs", run.id, READS_FILE)) : null;
}

const hourOf = (at) => `${new Date(at).toISOString().slice(0, 13)}:00Z`;

// The GitHub requests `runs` made, as their scripts counted them
// (gh-tally.mjs): `day` over the window and `busiestHour` in its busiest
// UTC clock hour, the one starting at `hour`, both of the requests GitHub
// charges to the hourly budget of 5000. `free` counts the ones it does not
// charge (a 304 Not Modified answer and the rate_limit read), `uncounted`
// the closure snapshots that failed and reported none of theirs, so `day`
// and `busiestHour` are short by those, and `unrecorded` the runs that left
// no reads file, such as runs from before runs counted their reads. Given
// `digestHour`, the digest's busiest hour, `inBusiestHour` gives the
// requests charged in it. `read` gives a run's lines (readsOf).
export function githubReads(runs, read = readsOf, digestHour) {
  const { hours, total } = tallied(runs, read);
  const reads = { ...total, ...busiest(hours) };
  if (digestHour !== undefined) {
    reads.inBusiestHour = hours.get(digestHour) ?? 0;
  }
  return reads;
}

// What githubReads adds up over `runs`, with the charged requests of each
// UTC clock hour in `hours`.
function tallied(runs, read) {
  const hours = new Map();
  const total = { day: 0, free: 0, uncounted: 0, unrecorded: 0 };
  for (const lines of runs.map((run) => read(run))) {
    total.unrecorded += lines === null ? 1 : 0;
    for (const { at, charged, free, uncounted = 0 } of lines ?? []) {
      total.day += charged;
      total.free += free;
      total.uncounted += uncounted;
      hours.set(hourOf(at), (hours.get(hourOf(at)) ?? 0) + charged);
    }
  }
  return { hours, total };
}

// The hour of `hours` with the most charged requests, the earliest of
// equals, or a null hour when none was charged.
function busiest(hours) {
  let top = { busiestHour: 0, hour: null };
  const ordered = [...hours].sort(([a], [b]) => a.localeCompare(b));
  for (const [hour, charged] of ordered) {
    if (charged > top.busiestHour) {
      top = { busiestHour: charged, hour };
    }
  }
  return top;
}

// One row per workflow and binding: how often it fired, how often it found
// nothing to do, where its time went, and the GitHub reads it made, in the
// digest's busiest hour too when `digestHour` names it.
export function workflowStats(runs, read = readsOf, digestHour) {
  const groups = new Map();
  for (const run of runs) {
    const key = `${run.workflow_name}|${bindingOf(run) ?? ""}`;
    if (!groups.has(key)) groups.set(key, { workflow: run.workflow_name, binding: bindingOf(run), runs: [] });
    groups.get(key).runs.push(run);
  }
  return [...groups.values()]
    .map(({ workflow, binding, runs: group }) => {
      const count = (status) => group.filter((run) => run.status === status).length;
      const idle = group.filter(idleOf).length;
      // ASSUMPTION: Archon moves started_at to the latest resume (a pbi-ask
      // run's wait node began six hours before its started_at), so these
      // minutes count a run that waited on a person from its resume only.
      const durations = group
        .filter((run) => run.completed_at)
        .map((run) => Date.parse(run.completed_at) - Date.parse(run.started_at));
      const costUsd = group.reduce((sum, run) => sum + runCost(run), 0);
      return {
        workflow,
        binding,
        runs: group.length,
        completed: count("completed"),
        failed: count("failed"),
        cancelled: count("cancelled"),
        live: group.filter((run) => LIVE.has(run.status)).length,
        idle,
        worked: count("completed") - idle,
        budgetSkips: group.filter((run) => says(run, SHORT_BUDGET)).length,
        memorySkips: group.filter((run) => says(run, SHORT_MEMORY)).length,
        slowSkips: group.filter((run) => says(run, SLOW_PICK)).length,
        githubReads: githubReads(group, read, digestHour),
        medianMinutes: durations.length > 0 ? minutes(median(durations)) : null,
        totalMinutes: minutes(durations.reduce((sum, ms) => sum + ms, 0)),
        costUsd: dollars(costUsd),
        heaviest: heaviestNodes(group),
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd || b.totalMinutes - a.totalMinutes);
}

// Why nobody would resume this failed run, or null when someone might. Each
// kind is a fact apply can check again before it abandons the run.
export function staleOf(run, { runs, bindings, installed, issueState }) {
  const later = supersededBy(run, runs);
  if (later) return { kind: "superseded", reason: `a later run on the same work completed (${later})` };
  if (issueState?.state === "closed") return { kind: "issue-closed", reason: `its issue #${issueState.number} is closed` };
  const binding = bindingOf(run);
  if (binding && !issueOf(run) && !bindings.includes(binding)) {
    return { kind: "binding-removed", reason: `the binding that started it, ${binding}, no longer exists` };
  }
  if (!installed.includes(run.workflow_name)) {
    return { kind: "workflow-removed", reason: `its workflow ${run.workflow_name} is no longer installed` };
  }
  return null;
}

// Failures that share a node and an error, numbers and ids aside, so a
// workflow bug that failed many runs shows as one line. A run with no failed
// node shares "before any node" or "after its nodes started" in place of a
// node, by whether any of its nodes started.
const placeOf = ({ node, nodeStarted }) => {
  if (node) return node.split(".").at(-1);
  return nodeStarted ? "after its nodes started" : "before any node";
};

export function failureGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const leaf = placeOf(entry);
    const first = entry.error.split("\n")[0].replace(/[0-9a-f]{7,}|\d+/gu, "#").slice(0, 120);
    const signature = `${entry.workflow} ${leaf}: ${first}`;
    const group = groups.get(signature) ?? { signature, runs: [], example: entry.error };
    if (!group.runs.includes(entry.id)) group.runs.push(entry.id);
    groups.set(signature, group);
  }
  return [...groups.values()].sort((a, b) => b.runs.length - a.runs.length);
}

function runEntry(run, now, repositoryOfRun) {
  return {
    id: run.id,
    workflow: run.workflow_name,
    binding: bindingOf(run),
    status: run.status,
    project: repositoryOfRun(run),
    issue: issueOf(run),
    startedAt: run.started_at,
    ageHours: Math.round((now - Date.parse(run.started_at)) / HOUR_MS),
    ...failureOf(run),
    workingPath: run.working_path ?? null,
  };
}

// Why the worktree's own branch holds work no remote has, or null. The
// cleanup's checks skip this, since it only meets merged branches; a failed
// run's branch may hold commits nobody pushed. The stash is shared by every
// worktree of a repository, so any stash keeps the worktree.
function branchLoss(git, path) {
  const unpushed = git(path, ["rev-list", "HEAD", "--not", "--remotes"]);
  if (unpushed.status !== 0) return `git cannot list its commits: ${replyLine(unpushed)}`;
  const count = unpushed.stdout.split("\n").filter((line) => line.trim() !== "").length;
  if (count > 0) return `its branch has ${count} commit(s) on no remote`;
  const stash = git(path, ["stash", "list"]);
  if (stash.status !== 0 || stash.stdout.trim() !== "") return "the repository has a stash";
  return null;
}

// What abandoning the run would leave behind. A run in a main checkout owns
// nothing there; a run worktree must lose nothing: the worktree cleanup's
// checks, and no commit or stash only this machine has.
export function worktreeState(git, path) {
  if (!path) return { kind: "none", keep: null };
  if (!existsSync(path)) return { kind: "gone", keep: null };
  try {
    const gitDir = git(path, ["rev-parse", "--absolute-git-dir"]);
    const common = git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (gitDir.status !== 0 || common.status !== 0) {
      return { kind: "unknown", keep: `git cannot read it: ${replyLine(gitDir.status !== 0 ? gitDir : common)}` };
    }
    if (samePath(gitDir.stdout.trim(), common.stdout.trim())) return { kind: "checkout", keep: null };
    const repo = join(common.stdout.trim(), "..");
    return { kind: "worktree", keep: keepReason(git, { repo, path }) ?? branchLoss(git, path) };
  } catch (error) {
    return { kind: "unknown", keep: error.message };
  }
}

// --- Issues ---

function itemState(run, repository, number) {
  const reply = run("gh", ["api", `repos/${repository}/issues/${number}`]);
  if (reply.status !== 0) return { number, state: "unknown" };
  const item = JSON.parse(reply.stdout);
  return {
    number,
    kind: item.pull_request ? "pull request" : "issue",
    state: item.state,
    merged: Boolean(item.pull_request?.merged_at),
    title: clip(item.title, 120),
  };
}

// The parks on one issue's comments, each with every later comment by someone
// with write access, so the session can see whether the owner answered.
export function parksOn(comments, { repository, issue, title }) {
  return parkedRecords(comments).map((record) => {
    const at = comments.find(({ id }) => id === record.commentId)?.created_at ?? "";
    const after = comments
      .filter((c) => c.id !== record.commentId && TRUSTED.has(c.author_association) && c.created_at > at)
      .map((c) => ({ id: c.id, at: c.created_at, record: isWorkflowRecord(c.body), excerpt: clip(c.body, 600) }));
    return { repository, issue, title, comment: record.commentId, parkedAt: at, blocked: record.blocked, unblocksWhen: record.unblocksWhen, after };
  });
}

function referencesOf({ issue, blocked, unblocksWhen }) {
  const numbers = [...`${blocked}\n${unblocksWhen}`.matchAll(REFERENCE)].map((match) => Number(match[1]));
  return [...new Set(numbers)].filter((number) => positive(number) && number !== issue).slice(0, 6);
}

function parkedIn(run, repository, runs) {
  const args = ["search", "issues", "--repo", repository, "--state", "open", "dod-guard-parked", "--json", "number,title", "--limit", "100"];
  const found = ghJson(run, args, `searching ${repository} for parked issues`);
  return found.flatMap(({ number, title }) =>
    parksOn(listComments(run, repository, number), { repository, issue: number, title }).map((park) => ({
      ...park,
      references: referencesOf(park).map((reference) => itemState(run, repository, reference)),
      asks: runs
        .filter((r) => r.workflow_name === "pbi-ask" && r.metadata?.inputs?.repository === repository && Number(r.metadata?.inputs?.issue) === number)
        .map((r) => ({ id: r.id, status: r.status, startedAt: r.started_at })),
    })),
  );
}

// --- Bindings ---

export function repositoryOf(git, cwd) {
  if (!cwd || !existsSync(cwd)) return null;
  const reply = git(cwd, ["remote", "get-url", "origin"]);
  return reply.status === 0 ? (REMOTE.exec(reply.stdout.trim())?.[1] ?? null) : null;
}

export function bindingIds(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try {
        return [readJson(join(dir, name)).binding.bindingId];
      } catch {
        return [];
      }
    });
}

const installedOf = (run) => archonJson(run, ["workflow", "list", "--json"]).workflows.map(({ name }) => name);

export function readBindings(git, dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      try {
        const { binding, schedule } = readJson(join(dir, name));
        const launch = binding.launch ?? {};
        return {
          id: binding.bindingId,
          workflow: launch.workflowName,
          cwd: launch.cwd,
          repository: repositoryOf(git, launch.cwd),
          intervalSeconds: schedule?.intervalSeconds ?? null,
          capacity: binding.capacity,
          overlap: binding.overlap,
          isolation: launch.isolation?.kind ?? "default",
          inputs: launch.inputs ?? {},
          resource: binding.resource,
        };
      } catch (error) {
        return { id: name, problem: `unreadable: ${error.message}` };
      }
    });
}

// The owner/name repository of each Archon project, by project id. A run
// names its project only by id (codebase_id); its listing has no repository.
// A repo project's key is owner/name; a folder project's key is not, so its
// repository is its folder's origin remote.
export function projectRepositories(run, git) {
  const { projects = [] } = archonJson(run, ["project", "list", "--json"]);
  return new Map(
    projects.flatMap(({ id, kind, key, default_cwd: cwd }) => {
      const repository = kind === "repo" && REPOSITORY.test(key ?? "") ? key : repositoryOf(git, cwd);
      return repository ? [[id, repository]] : [];
    }),
  );
}

// A run's repository: its project's, else its binding's, else null.
export const runRepository = (projects, bindings) => (run) =>
  projects.get(run.codebase_id) ?? bindings.find(({ id }) => id === bindingOf(run))?.repository ?? null;

// --- collect ---

// The newest runs of a window, newest first, and whether they reach back to
// its start. `read(limit)` lists the newest `limit` runs. A listing shorter
// than its limit holds every run Archon has, and one whose oldest run began
// before `since` holds the whole window, so neither needs a longer read.
// Otherwise the `limit` newest runs began over the time from their oldest to
// `now`, and the window is longer, so at that rate it holds `wanted` runs.
// Each read costs time that grows with its size, so reading `wanted` at once
// takes fewer rows in all than doubling the limit until it fits.
export function runsOfWindow(read, { now, since }) {
  let limit = FIRST_READ;
  for (;;) {
    const runs = read(limit);
    const oldest = Date.parse(runs.at(-1)?.started_at);
    if (runs.length < limit || oldest < since) return { runs, complete: true };
    if (limit >= RUN_CEILING) return { runs, complete: false };
    const wanted = Math.ceil((limit * (now - since) * ROOM) / Math.max(now - oldest, 1));
    limit = Math.min(RUN_CEILING, Math.max(wanted || 0, Math.ceil(limit * GROWTH)));
  }
}

export function gather({ run, git, triggersDir, packDir, now, hours, self, read = readsOf }) {
  const since = now - hours * HOUR_MS;
  const listing = (extra, limit) => archonJson(run, ["workflow", "runs", "--all", "--json", "--verbose", ...extra, "--limit", String(limit)]).runs;
  const { runs: newest, complete } = runsOfWindow((limit) => listing([], limit), { now, since });
  const listed = newest.filter(({ id }) => id !== self);
  const recent = listed.filter((r) => Date.parse(r.started_at) >= since);
  const bindings = readBindings(git, triggersDir);
  const bound = [...new Set(bindings.map(({ repository }) => repository).filter(Boolean))];
  const known = { runs: listed, bindings: bindings.map(({ id }) => id), installed: installedOf(run) };
  const repositoryOfRun = runRepository(projectRepositories(run, git), bindings);
  const open = listing(["--open"], OPEN_LIMIT).map((r) => {
    const entry = runEntry(r, now, repositoryOfRun);
    const issueState = entry.issue && REPOSITORY.test(entry.project ?? "") ? itemState(run, entry.project, entry.issue) : null;
    return { ...entry, stale: staleOf(r, { ...known, issueState }), issueState, worktree: worktreeState(git, r.working_path) };
  });
  const failures = recent.filter(({ status }) => status === "failed").map((r) => runEntry(r, now, repositoryOfRun));
  // Every fire a trigger binding started, the queues' included.
  const fired = githubReads(recent.filter((r) => bindingOf(r) !== null), read);
  return {
    window: {
      from: new Date(since).toISOString(),
      to: new Date(now).toISOString(),
      hours,
      complete,
    },
    writable: [...new Set([...bound, repositoryOf(git, packDir)].filter(Boolean))],
    bindings,
    workflows: workflowStats(recent, read, fired.hour),
    githubReads: fired,
    failures,
    failureGroups: failureGroups([...failures, ...open]),
    open,
    parks: bound.flatMap((repository) => parkedIn(run, repository, listed)),
  };
}

function whole(value, name, { min, max }) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`--${name} must be a whole number from ${min} to ${max}, not ${value}`);
  }
  return number;
}

// What collect tells the workflow about a digest: whether a session should go
// on, and the counts its one-line reason reports.
export function collected(digest, preview = false) {
  const counts = {
    runs: digest.workflows.reduce((sum, row) => sum + row.runs, 0),
    failed: digest.failures.length,
    open: digest.open.length,
    parks: digest.parks.length,
  };
  const nothing = counts.runs === 0 && counts.open === 0 && counts.parks === 0;
  const partial = digest.window.complete ? "" : `; only the newest ${RUN_CEILING} runs were read`;
  const reason = `${counts.runs} runs in the last ${digest.window.hours} hours (${counts.failed} failed), ${counts.open} failed runs nothing picked up, ${counts.parks} parked issues${partial}`;
  return { state: nothing ? "quiet" : preview ? "preview" : "ready", reason, ...counts };
}

function collectCommand({ dir, hours = "24", limit = "10", "pick-only": pickOnly = "false" }) {
  const span = whole(hours, "hours", { min: 1, max: 168 });
  const max = whole(limit, "limit", { min: 0, max: 50 });
  const preview = flagOption(pickOnly, "pick_only");
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  mkdirSync(dir, { recursive: true });
  const busy = busyWith(archonJson(runProcess, ["workflow", "status", "--all", "--json"]).runs, WORKFLOW, self);
  let chosen;
  if (busy.length > 0) {
    chosen = { state: "busy", reason: `${WORKFLOW} is already running (${busy.map(({ id }) => id).join(", ")})`, runs: 0, failed: 0, open: 0, parks: 0 };
  } else {
    const digest = { ...gather({ run: listingRun, git: runGit, triggersDir: TRIGGERS, packDir: PACK_DIR, now: Date.now(), hours: span, self }), limit: max };
    writeJson(files.digest(dir), digest);
    chosen = collected(digest, preview);
  }
  writeJson(files.collected(dir), chosen);
  return JSON.stringify(chosen);
}

// --- apply ---

// Why the condition the unpark rests on does not hold now, or null.
function unmet(run, when, comments, parkComment, digest) {
  if (when.type === "transient") {
    const { error, startedAt } = failedRunOf(digest, when.run);
    const parkedAt = comments.find(({ id }) => id === parkComment)?.created_at ?? "";
    if (!(Date.parse(parkedAt) >= Date.parse(startedAt))) return `the park came before run ${when.run}, so that run did not cause it`;
    return isTransient(error)
      ? null
      : `run ${when.run} did not fail for a provider or network reason`;
  }
  if (when.type === "merged" || when.type === "closed") {
    const endpoint = when.type === "merged" ? "pulls" : "issues";
    const reply = run("gh", ["api", `repos/${when.repository}/${endpoint}/${when.number}`]);
    if (reply.status !== 0) return `${when.repository}#${when.number} could not be read: ${replyLine(reply)}`;
    const item = JSON.parse(reply.stdout);
    if (when.type === "merged") return item.merged === true ? null : `${when.repository}#${when.number} is not merged`;
    return item.state === "closed" ? null : `${when.repository}#${when.number} is still open`;
  }
  const parked = comments.find(({ id }) => id === parkComment);
  const reply = comments.find(({ id }) => id === when.comment);
  if (!reply) return `comment ${when.comment} is not on the issue`;
  if (!TRUSTED.has(reply.author_association)) return `comment ${when.comment} is not by someone with write access`;
  if (!(reply.created_at > parked.created_at)) return `comment ${when.comment} came before the park`;
  if (isWorkflowRecord(reply.body)) return `comment ${when.comment} is a workflow record, not an answer`;
  return null;
}

function unparkOne({ run, park, digest, action }) {
  const comments = listComments(run, action.repository, action.issue);
  const parks = parkedRecords(comments);
  if (!parks.some(({ commentId }) => commentId === action.comment)) {
    return { refused: "that park is gone, so the issue is already released from it" };
  }
  // park.mjs's unpark deletes every park on the issue.
  if (parks.length > 1) return { refused: `the issue has ${parks.length} parks, and unparking would delete them all` };
  const reason = unmet(run, action.when, comments, action.comment, digest);
  if (reason) return { refused: reason };
  const result = park({ action: "unpark", repository: action.repository, issue: action.issue });
  if (!result.ok) throw new Error(result.problem);
  return { done: { reason: text(action.reason) }, wrote: true };
}

// Whether the reason the digest gave for the run being stale still holds. A
// later completed run stays completed; the rest can change in a day.
const STILL_STALE = {
  superseded: () => true,
  "issue-closed": ({ run, entry }) => itemState(run, entry.project, entry.issue).state === "closed",
  "binding-removed": ({ entry, triggersDir }) => !bindingIds(triggersDir).includes(entry.binding),
  "workflow-removed": ({ run, entry }) => !installedOf(run).includes(entry.workflow),
};

function abandonOne({ run, git, digest, action, triggersDir }) {
  const entry = digest.open.find(({ id }) => id === action.run);
  if (!entry.stale) return { refused: "nothing shows the run's work is done or dropped, so it may be the run to resume" };
  if (!STILL_STALE[entry.stale.kind]({ run, entry, triggersDir })) {
    return { refused: `the digest said ${entry.stale.reason}, and that no longer holds` };
  }
  const live = archonJson(run, ["workflow", "get", action.run, "--json"]);
  if (live.status !== "failed") return { refused: `the run is ${live.status} now` };
  const worktree = worktreeState(git, live.working_path);
  if (worktree.keep) return { refused: `its worktree must stay: ${worktree.keep}` };
  // Archon's abandon removes a run's worktree, uncommitted changes and all
  // (the branch stays), but only when the run's metadata proves Archon made
  // it (owned_worktree). Without that proof it keeps the folder and only
  // marks the run cancelled, so a main checkout is safe only without it.
  if (live.metadata?.owned_worktree && worktree.kind === "checkout") {
    return { refused: "Archon would remove the worktree it made for this run, and the run points at a main checkout" };
  }
  // What Archon removed and warned about goes into the report, so every
  // folder a review deleted is on record.
  const result = archonJson(run, ["workflow", "abandon", action.run, "--json"]);
  const done = { workflow: entry.workflow, stale: entry.stale.reason, reason: text(action.reason) };
  if (Array.isArray(result.releasedWorktrees)) done.removed = result.releasedWorktrees;
  if (Array.isArray(result.cleanupWarnings)) done.warnings = result.cleanupWarnings;
  return { done, wrote: true };
}

const markerOf = (key) => `<!-- daily-review ${key} -->`;

export function issueTextOf(action, runId) {
  const questions = (action.questions ?? []).map((question) => `- ${text(question)}`);
  const lines = [
    `# ${text(action.title)}`,
    markerOf(action.key),
    "## Idea",
    "",
    text(action.idea),
    "",
    "## Context",
    "",
    text(action.context),
    "",
    `Found by the daily-review run \`${runId}\`.`,
    ...(questions.length > 0 ? ["", "## Open questions", "", ...questions] : []),
  ];
  return pbiIssue(lines.join("\n"));
}

// A Backlog issue on the repository's linked Project.
export function fileBacklogIssue(run, { repository, title, body, scratch, what }) {
  const project = linkedProject(run, repository);
  const number = createIssue(run, { repository, title, body, scratch, what });
  inBacklog(run, { repository, issue: number, project });
  return number;
}

function fileOne({ run, file, action, runId, scratch, filed }) {
  if (!filed.has(action.repository)) {
    const args = ["issue", "list", "--repo", action.repository, "--author", "@me", "--state", "all", "--limit", "200", "--json", "number,body,state"];
    filed.set(action.repository, ghJson(run, args, `listing the issues filed on ${action.repository}`));
  }
  const earlier = filed.get(action.repository).find(({ body }) => String(body).includes(markerOf(action.key)));
  if (earlier) return { done: { issue: earlier.number, existing: true }, wrote: false };
  const { title, body, problem } = issueTextOf(action, runId);
  if (problem) return { refused: problem };
  const issue = file(run, { repository: action.repository, title, body, scratch, what: `filing ${action.key}` });
  return { done: { issue, title }, wrote: true };
}

const APPLY = { unpark: unparkOne, abandon: abandonOne, file: fileOne };

const LABELS = {
  unpark: ({ repository, issue }) => ({ kind: "unpark", repository, issue }),
  abandon: ({ run }) => ({ kind: "abandon", run }),
  file: ({ repository, key }) => ({ kind: "file", repository, key }),
};
const labelOf = (action) =>
  LABELS[action?.kind]?.(action) ?? { kind: action?.kind ?? null };

// One decision's outcome: refused with a reason, failed with an error, or
// done. A file decision claims its key only once it passes the digest's
// checks, so a wrong one never costs a later sound one with the same key.
function decide(context, action) {
  const { digest, keys } = context;
  const wrong = actionProblems(action, digest, keys);
  if (wrong.length > 0) return { refused: wrong.join("; ") };
  if (action.kind === "file") keys.add(action.key);
  if (context.writes >= digest.limit) {
    return { refused: `over this run's limit of ${digest.limit} writes` };
  }
  try {
    return APPLY[action.kind]({ ...context, action });
  } catch (error) {
    return { failed: error.message };
  }
}

// Each action is checked against the digest, then against live state just
// before its own write. One that fails either check is refused and the rest
// go on; one whose write fails is listed under failed. At most digest.limit
// writes happen.
export function applyDecisions({
  run,
  git,
  park = parkIssue,
  file = fileBacklogIssue,
  triggersDir = TRIGGERS,
  digest,
  decisions,
  runId,
  scratch,
}) {
  const problems = shapeProblems(digest, decisions);
  if (problems.length > 0) {
    throw new Error(`nothing was written: ${problems.join("; ")}`);
  }
  const result = { applied: [], refused: [], failed: [] };
  const context = { run, git, park, file, triggersDir, digest, runId, scratch };
  Object.assign(context, { filed: new Map(), keys: new Set(), writes: 0 });
  for (const action of decisions.actions) {
    const label = labelOf(action);
    const outcome = decide(context, action);
    if (outcome.failed !== undefined) {
      result.failed.push({ ...label, error: outcome.failed });
      continue;
    }
    if (outcome.refused) {
      result.refused.push({ ...label, reason: outcome.refused });
      continue;
    }
    result.applied.push({ ...label, ...outcome.done });
    context.writes += outcome.wrote ? 1 : 0;
  }
  return result;
}

function applyCommand({ dir }) {
  if (!existsSync(files.decisions(dir))) {
    throw new Error("the review session wrote no decisions.json");
  }
  const digest = readJson(files.digest(dir));
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  let result;
  try {
    result = applyDecisions({ run: runProcess, git: runGit, digest, decisions: readJson(files.decisions(dir)), runId, scratch: dir });
  } catch (error) {
    writeJson(files.applied(dir), { applied: [], refused: [], failed: [], problem: error.message });
    throw error;
  }
  const summary = `${result.applied.length} applied, ${result.refused.length} refused, ${result.failed.length} failed`;
  const applied = { ...result, summary };
  writeJson(files.applied(dir), applied);
  return { out: JSON.stringify(applied), code: result.failed.length > 0 ? 1 : 0 };
}

// --- report ---

function readIfThere(path) {
  if (!existsSync(path)) return null;
  try {
    return readJson(path);
  } catch {
    return null;
  }
}

const listOr = (value) => (Array.isArray(value) ? value : []);

// What the run found and did, from the files the nodes wrote: a failed node
// leaves no output a later node may read, but its files stay.
export function reportOf(dir) {
  const collected = readIfThere(files.collected(dir));
  const decisions = readIfThere(files.decisions(dir));
  const applied = readIfThere(files.applied(dir));
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? "collect did not finish; the run's log says why";
  if (state === "ready" && decisions === null) {
    reason = `${reason}; the review session wrote no readable decisions`;
  } else if (state === "ready" && applied === null) {
    reason = `${reason}; nothing was applied`;
  }
  if (applied?.problem) {
    reason = `${reason}; apply wrote nothing: ${applied.problem}`;
  }
  return {
    state,
    reason,
    applied: listOr(applied?.applied),
    refused: listOr(applied?.refused),
    failed: listOr(applied?.failed),
    findings: listOr(decisions?.findings),
    owner: listOr(decisions?.owner),
    summary: text(decisions?.summary),
  };
}

runCli({
  url: import.meta.url,
  name: "review.mjs",
  required: ["dir"],
  commands: {
    collect: collectCommand,
    apply: applyCommand,
    report: ({ dir }) => JSON.stringify(reportOf(dir), null, 2),
  },
});
