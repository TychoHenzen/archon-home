// The tick and its worker (archon-shared/scripts/worker.mjs): the nodes of a
// queue's tick that start the run which builds the root the tick picked, and
// the worker run's first node, which takes the tick's folder over.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { copyTickFolder, workerOf } from "../../archon-shared/scripts/worker.mjs";
import { liveWorker } from "./live-holder.mjs";
import { recordRoot } from "./roots.mjs";
import { readJson, writeJson } from "./pbi-io.mjs";
import { ownersOf } from "./route.mjs";
import { liveRunsOf } from "./run-list.mjs";
import { flowOf } from "./spec.mjs";
import { startWorker } from "./work.mjs";
import { workOutput } from "./work-output.mjs";

const WORK_FILE = "work.json";

// The worker run's first node. The tick that started it chose the root and
// read the Project, and left both in its own run folder: pick.json under pbi/,
// the Project snapshots, the plugin list review-prep reads and the dod-guard
// pin. A copy of that folder puts the worker where the queue run used to be
// after its pick, so its preflight, steps, close and report are the queue's
// own, unchanged. The copy leaves out the tick's github-reads.jsonl, which the
// daily review counts under the tick (copyTickFolder). Prints the pick's state,
// issue and reason, which the steps read as pick's output.
export function adoptCommand({ source, dir }) {
  const from = resolve(source);
  if (from === resolve(dir)) {
    throw new Error("--source is this run's own folder; it must be the tick's");
  }
  const chosen = join(from, "pbi", "pick.json");
  if (!existsSync(chosen)) {
    throw new Error(`${from} holds no pbi/pick.json: the tick that started this run chose no root`);
  }
  const { state, issue, reason } = readJson(chosen);
  if (state !== "picked") {
    throw new Error(`the tick that started this run chose no root (${state}: ${reason}), so there is nothing to do`);
  }
  copyTickFolder(from, dir);
  return JSON.stringify({ state, issue, reason });
}

// The tick's node after its pick that found work: starts the worker run for
// the picked root, in the repository's own checkout, and goes on once Archon
// has built that run's worktree. When Archon cannot build it, in one of the
// two ways work.mjs names, this prints outcome "gave-up" and the tick ends
// completed, with the root left as it was; any other failure fails the node.
// `--source` is the tick's own run folder, which the worker copies (adopt).
//
// Right before it starts the worker it asks Archon once more for a live run of
// that worker on the issue, one that is running, paused, or resumed and waiting
// to start. The pick found none, but a failed worker someone resumed since then
// would fight the new one over the issue's branch (#267). With one, it starts
// nothing and ends as "gave-up", so the tick is busy and the root stays as it
// was. `live` reads the live runs, the tests' seam.
// ASSUMPTION: a list of runs that cannot be read fails the node, because a
// tick that cannot tell would otherwise start the second run blind.
export function workCommand({ queue, workflow, dir, source, flow = "plan" }, live = liveRunsOf) {
  ownersOf(queue);
  const worker = workerOf(workflow);
  if (!worker) {
    throw new Error(`${workflow} has no worker run`);
  }
  const tick = process.env.WORKFLOW_ID;
  if (!tick) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const chosen = readJson(join(dir, "pick.json"));
  if (chosen.state !== "picked") {
    throw new Error(`the pick chose no root (${chosen.state}), so there is no worker to start`);
  }
  const running = liveWorker(live(process.cwd()), { worker, issue: chosen.issue, self: tick });
  if (running) {
    const named = `${running.workflow_name} ${running.id}`;
    const reason = `#${chosen.issue} already has a live run, ${named}, so no second worker was started`;
    const held = { outcome: "gave-up", run: null, reason };
    writeJson(join(dir, WORK_FILE), held);
    return workOutput(held, chosen.issue);
  }
  const inputs = [`source=${resolve(source)}`, `issue=${chosen.issue}`, `flow=${flowOf(flow)}`];
  const started = startWorker({ worker, tick, issue: chosen.issue, inputs, folder: process.cwd() });
  writeJson(join(dir, WORK_FILE), started);
  return workOutput(started, chosen.issue);
}

// The tick's close: what the run did, for report. A tick that took no root
// says why, as a queue run's close does; a tick whose worker started names the
// worker run, which holds the root from there on and closes it itself; a tick
// that gave up for its worktree is busy, as a tick short of API budget or
// memory is, so daily-review counts it as a tick given up and not as a
// failure, and it names no root, because the root was left as it was.
export function tickCommand({ dir }) {
  mkdirSync(dir, { recursive: true });
  const done = (fields) => {
    const { state, ...rest } = fields;
    const shown = { parked: false, discoveries: 0, released: "", steps: [], ...rest };
    recordRoot(dir, { state, ...shown });
    return JSON.stringify(shown, null, 2);
  };
  const chosen = join(dir, "pick.json");
  if (!existsSync(chosen)) {
    return done({ state: "none", issue: null, reason: "the run chose no root; its log says why" });
  }
  const { state, issue, reason } = readJson(chosen);
  if (state !== "picked") {
    return done({ state, issue, reason: `${state}: ${reason}` });
  }
  const worked = join(dir, WORK_FILE);
  if (!existsSync(worked)) {
    return done({ state, issue, reason: `#${issue} was chosen, but its worker run did not start; the run's log says why` });
  }
  const work = readJson(worked);
  if (work.outcome === "gave-up") {
    return done({ state: "busy", issue: null, reason: `busy: ${work.reason}` });
  }
  const building = work.pending ? " (its worktree was still being built when this tick ended)" : "";
  return done({ state, issue, reason: `#${issue} is built by worker run ${work.run} in a worktree of its own${building}` });
}
