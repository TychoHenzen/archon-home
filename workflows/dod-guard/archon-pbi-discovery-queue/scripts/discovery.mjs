// pbi-discovery-queue's script nodes. collect gathers the undecided records
// from the discoveries comments pbi queue runs left on their roots. apply
// carries out what the deciding session wrote: it checks every decision
// first, then files, tracks or drops each record, and writes each decision
// back into the comment its record came from. report reads what the run did
// from files, so it also reports a run whose nodes failed. The commands live
// in collect.mjs and apply.mjs; this file names them, with preflight and report.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { checkoutReady, repositoryReady } from "../../archon-pbi/scripts/checkout.mjs";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { startWorker } from "../../archon-pbi/scripts/work.mjs";
import { linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { copyTickFolder, workerOf } from "../../archon-shared/scripts/worker.mjs";
import { applyCommand } from "./apply.mjs";
import { collectCommand, detachAtBase } from "./collect.mjs";
import { housekeepingSummary } from "./housekeeping.mjs";
import { appliedPath, collectedPath, queuePath, readJson, writeJson } from "./run-files.mjs";

const WORK_FILE = "work.json";

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project is
// read here so a repository without one stops before the deciding session.
// `dod_guard` is the dod-guard export the pin step took for this run, which
// the deciding session reads. The tick (--in-place=true) runs in the
// repository's own checkout with no worktree, since it only reads GitHub; the
// worker run it starts proves its own worktree (archon-shared/scripts/worker.mjs).
function preflightCommand({ dir, "in-place": inPlace = "false" }) {
  const dodGuard = pinnedRoot();
  const repository = flagOption(inPlace, "--in-place") ? repositoryReady() : checkoutReady({ push: false });
  linkedProject(runProcess, repository);
  mkdirSync(dir, { recursive: true });
  return JSON.stringify({ repository, dod_guard: dodGuard });
}

// The tick's node after its collect found records: starts the worker run that
// decides them, in the repository's own checkout, and goes on once Archon has
// built that run's worktree. When Archon cannot build it, in one of the two
// ways work.mjs names, this prints outcome "gave-up" and the tick ends
// completed, with every record still waiting; any other failure fails the
// node. `--source` is the tick's own run folder, which the worker copies.
function workCommand({ workflow, dir, source }) {
  const worker = workerOf(workflow);
  if (!worker) {
    throw new Error(`${workflow} has no worker run`);
  }
  const tick = process.env.WORKFLOW_ID;
  if (!tick) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const collected = readJson(collectedPath(dir));
  if (collected.state !== "ready") {
    throw new Error(`collect found no record to decide (${collected.state}), so there is no worker to start`);
  }
  const started = startWorker({ worker, tick, inputs: [`source=${resolve(source)}`], folder: process.cwd() });
  writeJson(join(dir, WORK_FILE), started);
  const reason = started.reason ?? `worker run ${started.run} decides them in a worktree of its own`;
  return JSON.stringify({ outcome: started.outcome, run: started.run, reason });
}

// The worker run's first node: copies the tick's run folder, which holds
// collected.json, queue.json and the dod-guard pin, so the worker goes on
// from the tick's collect. The copy leaves out the tick's github-reads.jsonl,
// which the daily review counts under the tick (copyTickFolder). Prints the
// collect's result.
function adoptCommand({ source, dir }) {
  const from = resolve(source);
  const own = resolve(dir);
  if (from === own) {
    throw new Error("--source is this run's own folder; it must be the tick's");
  }
  const chosen = join(from, "discovery", "collected.json");
  if (!existsSync(chosen)) {
    throw new Error(`${from} holds no discovery/collected.json: the tick that started this run collected nothing`);
  }
  const collected = readJson(chosen);
  if (collected.state !== "ready") {
    throw new Error(`the tick that started this run found no record to decide (${collected.state}: ${collected.reason})`);
  }
  copyTickFolder(from, own);
  return JSON.stringify(collected);
}

// The worker's first work: moves its worktree to the default branch (the
// tick could not) and records the commit in queue.json, which the deciding
// session reads, and in the collect's reason, which the report shows.
function baseCommand({ dir }) {
  const queue = readJson(queuePath(dir));
  const base = detachAtBase(process.cwd());
  writeJson(queuePath(dir), { ...queue, base });
  const collected = readJson(collectedPath(dir));
  const [taken, ...unread] = String(collected.reason).split("; unreadable: ");
  const unreadable = unread.length > 0 ? `; unreadable: ${unread.join("; unreadable: ")}` : "";
  writeJson(collectedPath(dir), { ...collected, reason: `${taken}, read at ${base.branch} ${base.sha}${unreadable}` });
  return JSON.stringify(base);
}

// Where a housekeeping record of `repository` goes: the combined issue to track
// it on, or null when the session files a new one, and the combined issues that
// were split or replaced, which take no record. queue.json names this for the
// product's repository only, so the session asks for a tool's.
function housekeepingCommand({ repository }) {
  if (!repository) {
    throw new Error("missing --repository");
  }
  return JSON.stringify(housekeepingSummary(runProcess, repository));
}

// What the run did, from the files collect and apply wrote: a failed node
// leaves no output a later node may read, but its files stay.
function reportCommand({ dir }) {
  const collected = existsSync(collectedPath(dir)) ? readJson(collectedPath(dir)) : null;
  const applied = existsSync(appliedPath(dir)) ? readJson(appliedPath(dir)) : null;
  const worked = existsSync(join(dir, WORK_FILE)) ? readJson(join(dir, WORK_FILE)) : null;
  // A tick that gave up for its worktree is busy, as a tick short of API
  // budget or memory is, so daily-review counts it as a tick given up and not
  // as a failure; every record waits for the next tick.
  if (worked?.outcome === "gave-up") {
    return JSON.stringify({ state: "busy", reason: worked.reason, filed: [], tracked: [], dropped: [], summary: "" }, null, 2);
  }
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? "collect did not finish; the run's log says why";
  if (worked?.outcome === "started") {
    reason = `${reason}; worker run ${worked.run} decides them in a worktree of its own`;
  } else if (state === "ready" && applied === null) {
    reason = `${reason}; nothing was applied, so every record still waits`;
  }
  const empty = { filed: [], tracked: [], dropped: [], summary: "" };
  return JSON.stringify({ state, reason, ...empty, ...(applied ?? {}) }, null, 2);
}

runCli({
  url: import.meta.url,
  name: "discovery.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    apply: applyCommand,
    report: reportCommand,
    adopt: adoptCommand,
    base: baseCommand,
    housekeeping: housekeepingCommand,
    work: workCommand,
  },
});
