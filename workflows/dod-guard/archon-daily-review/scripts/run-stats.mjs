// What the digest says about the runs of the last day: how often each workflow
// fired, how often it found nothing to do, where its time and money went, and
// the GitHub requests it made.
import { join } from "node:path";
import { OUT_OF_TIME } from "../../archon-pbi/scripts/deadline.mjs";
import { LIVE } from "../../archon-pbi/scripts/runs.mjs";
import { LOW_BUDGET } from "../../archon-shared/scripts/gh-budget.mjs";
import { READS_FILE, readTally } from "../../archon-shared/scripts/gh-tally.mjs";
import { LOW_MEMORY } from "../../archon-shared/scripts/memory.mjs";
import { OFFLINE } from "../../archon-shared/scripts/network.mjs";
import { NO_WORKTREE } from "../../archon-shared/scripts/worker.mjs";
import { gaveUpForWorktree } from "./run-entries.mjs";
import { bindingOf, depth, idleOf, issueOf, says, topNodes } from "./run-nodes.mjs";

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
// And so is a tick that chose a root and then gave up because Archon could not
// build its worker's worktree (worker.mjs): a slow git or a failed submodule
// checkout. Such a run is completed, so it is no failure, and the root it
// chose stays as it was. Its work node and its report both say it.
const SETUP_SKIP = new RegExp(`"reason":\\s*"(?:busy: )?${NO_WORKTREE}`, "u");
// And so is a tick that lost its connection to GitHub (network.mjs).
const LOST_CONNECTION = new RegExp(`"reason":\\s*"(?:busy: )?${OFFLINE}`, "u");

// A run that gave up its tick for its worktree: the tick that says so, or the
// worker run Archon failed while building it.
const setupSkip = (run) => says(run, SETUP_SKIP) || gaveUpForWorktree(run);

const minutes = (ms) => Math.round(ms / 6000) / 10;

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

// How many of the runs gave up their tick, and for which reason.
const skipsOf = (group) => ({
  budgetSkips: group.filter((run) => says(run, SHORT_BUDGET)).length,
  memorySkips: group.filter((run) => says(run, SHORT_MEMORY)).length,
  slowSkips: group.filter((run) => says(run, SLOW_PICK)).length,
  setupSkips: group.filter(setupSkip).length,
  offlineSkips: group.filter((run) => says(run, LOST_CONNECTION)).length,
});

export function deliveryStats(runs) {
  const held = new Set();
  const completed = new Set();
  let holds = 0;
  let tokens = 0;
  let measured = 0;
  for (const run of [...runs].sort((a, b) => a.started_at.localeCompare(b.started_at))) {
    const issue = issueOf(run);
    if (!issue || !run.codebase_id) continue;
    const key = `${run.codebase_id}/${issue}`;
    for (const node of topNodes(run)) {
      const usage = node.execution?.spend?.tokens?.value;
      if (Number.isFinite(usage?.input) && Number.isFinite(usage.output)) {
        tokens += usage.input + usage.output;
        measured++;
      }
    }
    const report = topNodes(run).find(node => node.nodeId === "report")?.outputPreview ?? "";
    if (/"state":\s*"held"|"reason":\s*"#\d+ is held/u.test(report)) {
      held.add(key);
      holds++;
    }
    if (run.status === "completed" && /"reason":\s*"#\d+ is complete"/u.test(report)) completed.add(key);
  }
  return {
    holds, repeatHolds: holds - held.size, completedRoots: completed.size,
    recovered: [...held].filter(key => completed.has(key)).length,
    reportedTokens: measured ? tokens : null,
    reportedTokensPerCompletion: measured && completed.size ? Math.round(tokens / completed.size) : null,
  };
}

// One row of the digest: how often a workflow fired from a binding, how often
// it found nothing to do, where its time went, and the GitHub reads it made.
function rowOf({ workflow, binding, runs: group }, read, digestHour) {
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
    failed: count("failed") - group.filter(gaveUpForWorktree).length,
    cancelled: count("cancelled"),
    live: group.filter((run) => LIVE.has(run.status)).length,
    idle,
    worked: count("completed") - idle,
    ...(/^pbi-(build|refine|merge)-work$/u.test(workflow) ? { delivery: deliveryStats(group) } : {}),
    ...skipsOf(group),
    githubReads: githubReads(group, read, digestHour),
    medianMinutes: durations.length > 0 ? minutes(median(durations)) : null,
    totalMinutes: minutes(durations.reduce((sum, ms) => sum + ms, 0)),
    costUsd: dollars(costUsd),
    heaviest: heaviestNodes(group),
  };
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
    .map((group) => rowOf(group, read, digestHour))
    .sort((a, b) => b.costUsd - a.costUsd || b.totalMinutes - a.totalMinutes);
}

// The rows of the bindings in `silent` ({ workflow, id }) that started no run,
// so a binding that went quiet still shows, with no runs.
export const quietStats = (silent, read = readsOf, digestHour) =>
  silent.map(({ workflow, id }) => rowOf({ workflow, binding: id, runs: [] }, read, digestHour));
