// daily-review's script nodes. collect reads what Archon ran in the last day,
// the failed runs nothing has picked up, every parked issue on the bound
// repositories and every trigger binding, into digest.json. One fresh session
// reads the digest and writes decisions.json. apply checks each action in it
// against live state just before its write and refuses what no longer holds.
// report reads the files, so it also reports a run whose nodes failed.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { listComments, runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { busyWith, LIVE } from "../../archon-pbi/scripts/queue.mjs";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { createIssue, ghJson, inBacklog, linkedProject, pbiIssue, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { LOW_BUDGET } from "../../archon-shared/scripts/gh-budget.mjs";
import { READS_FILE, readTally } from "../../archon-shared/scripts/gh-tally.mjs";
import { LOW_MEMORY } from "../../archon-shared/scripts/memory.mjs";
import { keepReason, runGit, samePath } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");
const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const WORKFLOW = "daily-review";
const TRIGGERS = join(homedir(), ".archon", "triggers");
const PACK_DIR = fileURLToPath(new URL("../..", import.meta.url));
// The listing has no date filter, so collect reads this many of the newest
// runs and says in the digest when the window held more.
const RUN_LIMIT = 400;
const OPEN_LIMIT = 200;
const HOUR_MS = 3_600_000;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// ASSUMPTION: a queue fire that found nothing to do says so as state idle or
// busy in a top-level node's output, as every pbi queue's pick, collect or
// report does in Archon 0.14. A workflow that reports it another way counts
// as worked.
const IDLE = /"state":"(?:idle|busy)"/u;
// ASSUMPTION: a queue run that picked a root and stopped because it was held
// (parked or blocked) reports "#<n> is held" as its reason. Such a run did no
// work on the root, so it supersedes no earlier run.
const HELD = /"reason":"#\d+ is held/u;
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
// The issue of every root a queue run took, as its report lists them.
// report prints indented, so whitespace may sit around each number.
const ROOTS = /"roots":\s*\[([\d,\s]*)\]/u;
// ASSUMPTION: every record a workflow leaves on an issue carries an HTML
// comment marker, and a person's reply does not. Every comment on these
// repositories is posted with the owner's token, so the author cannot tell
// them apart.
const MARKER = /<!--\s*[\w-]+/u;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const KEY = /^[a-z0-9][a-z0-9-]{2,80}$/u;
const REMOTE = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u;
const REFERENCE = /(?:#|\b(?:PR|pull request|issue)\s+#?)(\d+)\b/giu;
const TITLE_LIMIT = 200;
const KINDS = ["unpark", "abandon", "file"];
const CONDITIONS = ["merged", "closed", "answered", "transient"];
// Failures that say nothing about the work: the model provider or the network
// dropped the run. A park caused by one is released for another try.
// ASSUMPTION: these phrases are how Archon 0.14 and its Claude provider word
// such a failure. One worded otherwise is not released; the session reports it.
const TRANSIENT = [
  /provider stream ended/iu,
  /rate.?limit/iu,
  /overloaded/iu,
  /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/u,
  /\bHTTP 50[234]\b|\b50[234] (?:Bad Gateway|Service Unavailable|Gateway Timeout)\b/iu,
];
const AREAS = ["trigger", "workflow", "failure", "park", "other"];

const files = {
  digest: (dir) => join(dir, "digest.json"),
  collected: (dir) => join(dir, "collected.json"),
  decisions: (dir) => join(dir, "decisions.json"),
  applied: (dir) => join(dir, "applied.json"),
};
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const clip = (value, max) => {
  const whole = String(value ?? "").trim();
  return whole.length > max ? `${whole.slice(0, max)}...` : whole;
};
const minutes = (ms) => Math.round(ms / 6000) / 10;
const positive = (value) => Number.isInteger(value) && value > 0;

// --- Runs ---

export const bindingOf = (run) => run.metadata?.resource_start?.bindingId ?? null;
const topNodes = (run) => (run.nodes ?? []).filter(({ nodeId }) => !String(nodeId).includes("."));
const depth = (nodeId) => String(nodeId).split(".").length;
const says = (run, pattern) => topNodes(run).some(({ outputPreview }) => pattern.test(String(outputPreview ?? "")));

export function idleOf(run) {
  return run.status === "completed" && says(run, IDLE);
}

// The deepest failed node names the cause: a parent node fails because a
// node inside it did.
export function failureOf(run) {
  const failed = (run.nodes ?? []).filter(({ state }) => state === "failed");
  const node = failed.reduce((best, next) => (best && depth(best.nodeId) >= depth(next.nodeId) ? best : next), null);
  return node ? { node: node.nodeId, error: clip(node.error ?? node.outputPreview, 600) } : { node: null, error: "" };
}

// The issue a run worked on: its input, or the first issue a top-level node
// reported (a queue's pick, or the last root a queue run took).
export function issueOf(run) {
  const input = Number(run.metadata?.inputs?.issue);
  if (positive(input)) return input;
  for (const { outputPreview } of topNodes(run)) {
    const found = Number(/"issue":(\d+)/u.exec(String(outputPreview ?? ""))?.[1]);
    if (positive(found)) return found;
  }
  return null;
}

// Every issue a run worked on: issueOf's, and each root a queue run that
// takes several roots lists in its report.
export function issuesOf(run) {
  const issues = new Set([issueOf(run)].filter(positive));
  for (const { outputPreview } of topNodes(run)) {
    const listed = ROOTS.exec(String(outputPreview ?? ""))?.[1] ?? "";
    listed.split(",").map(Number).filter(positive).forEach((issue) => issues.add(issue));
  }
  return [...issues];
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
        githubReads: githubReads(group, read, digestHour),
        medianMinutes: durations.length > 0 ? minutes(median(durations)) : null,
        totalMinutes: minutes(durations.reduce((sum, ms) => sum + ms, 0)),
        costUsd: dollars(costUsd),
        heaviest: heaviestNodes(group),
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd || b.totalMinutes - a.totalMinutes);
}

// Runs on the same line of work: the same workflow on the same issue of the
// same project, or the same binding (or workflow) when a run has no issue.
// codebase_id is the run's Archon project, so two repositories' issues of one
// number are two lines. A queue run that took several roots is on each
// root's line.
const issueLine = (run, issue) => `${run.workflow_name}|${run.codebase_id ?? ""}|${issue}`;
const lineOf = (run) => {
  const issue = issueOf(run);
  return issue ? issueLine(run, issue) : (bindingOf(run) ?? run.workflow_name);
};
// The lines a completed run did its work on: none for an idle fire, and none
// for the root a pick stopped on at once because it was held. A queue run
// that took several roots reports only its last one's reason, so a held
// reason is about that root (issueOf), and the roots it took before it
// still count.
const workedLines = (run) => {
  if (run.status !== "completed" || idleOf(run)) {
    return [];
  }
  const issues = issuesOf(run);
  const held = says(run, HELD);
  if (issues.length === 0) {
    return held ? [] : [lineOf(run)];
  }
  const stopped = held ? issueOf(run) : null;
  return issues.filter((issue) => issue !== stopped).map((issue) => issueLine(run, issue));
};

// The first later run on the same line that did its work, or null. A failed
// run with one is not the run anyone would resume.
export function supersededBy(run, runs) {
  const line = lineOf(run);
  const started = Date.parse(run.started_at);
  const later = runs
    .filter((other) => Date.parse(other.started_at) > started && workedLines(other).includes(line))
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  return later[0]?.id ?? null;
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
// workflow bug that failed many runs shows as one line.
export function failureGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.node) continue;
    const leaf = entry.node.split(".").at(-1);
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
      .map((c) => ({ id: c.id, at: c.created_at, record: MARKER.test(c.body ?? ""), excerpt: clip(c.body, 600) }));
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

export function gather({ run, git, triggersDir, packDir, now, hours, self, read = readsOf }) {
  const since = now - hours * HOUR_MS;
  const listing = (extra, limit) => archonJson(run, ["workflow", "runs", "--all", "--json", "--verbose", ...extra, "--limit", String(limit)]).runs;
  const newest = listing([], RUN_LIMIT);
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
      complete: newest.length < RUN_LIMIT || Date.parse(newest.at(-1).started_at) < since,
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
    const digest = { ...gather({ run: runProcess, git: runGit, triggersDir: TRIGGERS, packDir: PACK_DIR, now: Date.now(), hours: span, self }), limit: max };
    writeJson(files.digest(dir), digest);
    const counts = {
      runs: digest.workflows.reduce((sum, row) => sum + row.runs, 0),
      failed: digest.failures.length,
      open: digest.open.length,
      parks: digest.parks.length,
    };
    const nothing = counts.runs === 0 && counts.open === 0 && counts.parks === 0;
    const partial = digest.window.complete ? "" : `; only the newest ${RUN_LIMIT} runs were read`;
    const reason = `${counts.runs} runs in the last ${span} hours (${counts.failed} failed), ${counts.open} failed runs nothing picked up, ${counts.parks} parked issues${partial}`;
    chosen = { state: nothing ? "quiet" : preview ? "preview" : "ready", reason, ...counts };
  }
  writeJson(files.collected(dir), chosen);
  return JSON.stringify(chosen);
}

// --- apply ---

function isStringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

const failedRunOf = (digest, id) => [...digest.failures, ...digest.open].find((entry) => entry.id === id);
const pullOrIssue = (when) => REPOSITORY.test(String(when.repository)) && positive(when.number);
const WHEN_SHAPES = {
  merged: { ok: pullOrIssue, needs: "repository and number" },
  closed: { ok: pullOrIssue, needs: "repository and number" },
  answered: { ok: (when) => positive(when.comment), needs: "comment" },
  transient: {
    ok: (when, action, digest) => RUN_ID.test(String(when.run)) && failedRunOf(digest, when.run)?.issue === action.issue,
    needs: "run, a failed run in the digest on the same issue",
  },
};

function actionProblems(action, at, digest) {
  if (!KINDS.includes(action?.kind)) return [`${at}: kind must be one of ${KINDS.join(", ")}`];
  const problems = text(action.reason) === "" ? [`${at}: reason is empty`] : [];
  if (action.kind === "unpark") {
    const known = digest.parks.some(
      (park) => park.repository === action.repository && park.issue === action.issue && park.comment === action.comment,
    );
    if (!known) problems.push(`${at}: no park in the digest matches ${action.repository}#${action.issue} comment ${action.comment}`);
    const when = action.when ?? {};
    if (!CONDITIONS.includes(when.type)) {
      problems.push(`${at}: when.type must be one of ${CONDITIONS.join(", ")}`);
    } else if (!WHEN_SHAPES[when.type].ok(when, action, digest)) {
      problems.push(`${at}: when ${when.type} needs ${WHEN_SHAPES[when.type].needs}`);
    }
  } else if (action.kind === "abandon") {
    if (!RUN_ID.test(String(action.run)) || !digest.open.some(({ id }) => id === action.run)) {
      problems.push(`${at}: run ${action.run} is not a failed run in the digest`);
    }
  } else {
    if (!digest.writable.includes(action.repository)) problems.push(`${at}: ${action.repository} is not a repository this run may file on`);
    if (!KEY.test(String(action.key))) problems.push(`${at}: key must be 3 to 81 lowercase letters, digits and hyphens`);
    if (text(action.title) === "" || text(action.title).length > TITLE_LIMIT) problems.push(`${at}: title must be 1 to ${TITLE_LIMIT} characters`);
    if (text(action.idea) === "" || text(action.context) === "") problems.push(`${at}: idea and context must be filled`);
    if (action.questions !== undefined && !isStringList(action.questions)) problems.push(`${at}: questions must be a list of strings`);
  }
  return problems;
}

function noteProblems(list, name, fields) {
  if (!Array.isArray(list)) return [`${name} must be a list`];
  return list.flatMap((item, index) => {
    const missing = fields.filter((field) => text(item?.[field]) === "");
    return missing.length > 0 ? [`${name}[${index}]: ${missing.join(", ")} must be filled`] : [];
  });
}

// Problems with the file as a whole. Any of them means the session misread
// its brief, so apply writes nothing.
export function shapeProblems(digest, decisions) {
  if (!decisions || typeof decisions !== "object") return ["decisions.json is not an object"];
  if (!Array.isArray(decisions.actions)) return ["actions must be a list"];
  const problems = decisions.actions.flatMap((action, index) => actionProblems(action, `actions[${index}]`, digest));
  const keys = decisions.actions.filter(({ kind }) => kind === "file").map(({ key }) => key);
  if (new Set(keys).size !== keys.length) problems.push("two file actions share a key");
  problems.push(...noteProblems(decisions.findings, "findings", ["area", "subject", "finding", "recommendation"]));
  if (Array.isArray(decisions.findings)) {
    decisions.findings.forEach((finding, index) => {
      if (!AREAS.includes(finding?.area)) problems.push(`findings[${index}]: area must be one of ${AREAS.join(", ")}`);
    });
  }
  problems.push(...noteProblems(decisions.owner, "owner", ["repository", "question", "recommended", "why"]));
  // Answering on the issue is what releases a park, so a question the owner
  // cannot place on its issue cannot be acted on.
  if (Array.isArray(decisions.owner)) {
    decisions.owner.forEach((entry, index) => {
      const parked = digest.parks.some(({ repository, issue }) => repository === entry?.repository && issue === entry?.issue);
      if (!parked) problems.push(`owner[${index}]: repository and issue must name one of the digest's parks`);
    });
  }
  if (text(decisions.summary) === "") problems.push("summary is empty");
  return problems;
}

// Why the condition the unpark rests on does not hold now, or null.
function unmet(run, when, comments, parkComment, digest) {
  if (when.type === "transient") {
    const { error, startedAt } = failedRunOf(digest, when.run);
    const parkedAt = comments.find(({ id }) => id === parkComment)?.created_at ?? "";
    if (!(Date.parse(parkedAt) >= Date.parse(startedAt))) return `the park came before run ${when.run}, so that run did not cause it`;
    return TRANSIENT.some((pattern) => pattern.test(error)) ? null : `run ${when.run} did not fail for a provider or network reason`;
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
  if (MARKER.test(reply.body ?? "")) return `comment ${when.comment} is a workflow record, not an answer`;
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
const labelOf = (action) => LABELS[action.kind](action);

// Each action is checked against live state just before its own write. One
// that no longer holds is refused and the rest go on; one whose write fails is
// listed under failed. At most digest.limit writes happen.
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
  const filed = new Map();
  let writes = 0;
  for (const action of decisions.actions) {
    const label = labelOf(action);
    if (writes >= digest.limit) {
      result.refused.push({ ...label, reason: `over this run's limit of ${digest.limit} writes` });
      continue;
    }
    try {
      const outcome = APPLY[action.kind]({ run, git, park, file, triggersDir, digest, action, runId, scratch, filed });
      if (outcome.refused) {
        result.refused.push({ ...label, reason: outcome.refused });
      } else {
        result.applied.push({ ...label, ...outcome.done });
        writes += outcome.wrote ? 1 : 0;
      }
    } catch (error) {
      result.failed.push({ ...label, error: error.message });
    }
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
