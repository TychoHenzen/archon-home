// pbi-follow-up-queue's script nodes. collect finds the follow-up issues
// whose followed issue has closed. The worker run then moves to the default
// branch (base), runs each follow-up's command (execute), and, after a
// session judges the output, apply closes the follow-up or asks the owner.
// The commands live in collect.mjs, execute.mjs and apply.mjs; this file names
// them, with preflight and the worker's. The report node is not here: it runs
// after a failed dod-guard pin, so it has a script of its own that loads none
// of the modules these commands load (check-report.mjs).
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { checkoutReady, repositoryReady } from "../../archon-pbi/scripts/checkout.mjs";
import { prepareAtBase } from "../../archon-pbi/scripts/detach.mjs";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { startWorker } from "../../archon-pbi/scripts/work.mjs";
import { linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { copyTickFolder, workerOf } from "../../archon-shared/scripts/worker.mjs";
import { applyCommand } from "./apply.mjs";
import { collectCommand } from "./collect.mjs";
import { executeCommand } from "./execute.mjs";
import { collectedPath, queuePath, readJson, workPath, writeJson } from "./run-files.mjs";
import { validateCommand } from "./verdict-files.mjs";

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project is
// read here so a repository without one stops before the judging session, and
// apply sets a closed follow-up Done on it. `dod_guard` is the dod-guard
// export the pin step took for this run, which the judging session reads. The
// tick (--in-place=true) runs in the repository's own checkout with no
// worktree, since it only reads GitHub; the worker run it starts proves its
// own worktree (archon-shared/scripts/worker.mjs).
function preflightCommand({ dir, "in-place": inPlace = "false" }) {
  const dodGuard = pinnedRoot();
  const repository = flagOption(inPlace, "--in-place") ? repositoryReady() : checkoutReady({ push: false });
  linkedProject(runProcess, repository);
  mkdirSync(dir, { recursive: true });
  return JSON.stringify({ repository, dod_guard: dodGuard });
}

// The tick's node after its collect found follow-ups: starts the worker run
// that checks them, in the repository's own checkout, and goes on once Archon
// has built that run's worktree. When Archon cannot build it, in one of the
// two ways work.mjs names, this prints outcome "gave-up" and the tick ends
// completed, with every follow-up still waiting; any other failure fails the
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
    throw new Error(`collect found no follow-up to check (${collected.state}), so there is no worker to start`);
  }
  const started = startWorker({ worker, tick, inputs: [`source=${resolve(source)}`], folder: process.cwd() });
  writeJson(workPath(dir), started);
  const reason = started.reason ?? `worker run ${started.run} checks them in a worktree of its own`;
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
  const chosen = join(from, "follow-up", "collected.json");
  if (!existsSync(chosen)) {
    throw new Error(`${from} holds no follow-up/collected.json: the tick that started this run collected nothing`);
  }
  const collected = readJson(chosen);
  if (collected.state !== "ready") {
    const found = `${collected.state}: ${collected.reason}`;
    throw new Error(`the tick that started this run found no follow-up to check (${found})`);
  }
  copyTickFolder(from, own);
  return JSON.stringify(collected);
}

// The worker's first work: moves its worktree to the default branch (the
// tick could not) and records the commit in queue.json, which the judging
// session reads and the comments quote, and in the collect's reason, which
// the report shows.
function baseCommand({ dir }) {
  const queue = readJson(queuePath(dir));
  const base = prepareAtBase(process.cwd());
  writeJson(queuePath(dir), { ...queue, base });
  const collected = readJson(collectedPath(dir));
  writeJson(collectedPath(dir), { ...collected, reason: `${collected.reason}, read at ${base.branch} ${base.sha}` });
  return JSON.stringify(base);
}

runCli({
  url: import.meta.url,
  name: "check.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    execute: executeCommand,
    validate: validateCommand,
    apply: applyCommand,
    adopt: adoptCommand,
    base: baseCommand,
    work: workCommand,
  },
});
