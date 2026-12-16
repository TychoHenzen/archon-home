// The queues' close and report nodes: settling the root a run took, letting
// its branch go, posting the discoveries its stages recorded, and the report
// of what the run did.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { isNetworkFailure, reachGitHub, waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { letGo } from "./checkout.mjs";
import { publishDiscoveries, runProcess } from "./discoveries.mjs";
import { holdIssue } from "./hold.mjs";
import { runFailedStep, runLimitStop, waitReason } from "./limit.mjs";
import { historyOf, readJson, writeJson } from "./pbi-io.mjs";
import { handoffReader } from "./pbi-route.mjs";
import { readQueue } from "./queue.mjs";
import { capped, routeRoot } from "./route.mjs";

// The id every pbi-*-work workflow gives the node that checks the worker's
// worktree before its first step; a run log names a failed node by it.
const WORKER_PREFLIGHT = "preflight";

// Why close leaves a root as it is without reading its queue again, or null:
// its last route stopped, a provider limit stopped the run, or the worker's
// own preflight failed before any step ran.
function stoppedReason(dir) {
  const last = join(dir, "route.json");
  const route = existsSync(last) ? readJson(last) : null;
  return route?.action === "stop" ? (route.reason ?? "") : null;
}

const RESUMED = "the run's discoveries post when the resumed run closes";
const limitReason = (limit) => (limit ? `${waitReason(limit)}; ${RESUMED}` : null);

function preflightReason(failed, number) {
  if (failed?.node !== WORKER_PREFLIGHT) {
    return null;
  }
  const said = failed.error || "Archon recorded no error for it";
  const error = said.split(/\r?\n/u)[0];
  const ran = `the worker's ${WORKER_PREFLIGHT} failed before any step ran`;
  return `${ran}: ${error}; #${number} stays as it was`;
}

// A step that lost its connection, or the model's provider, says nothing about
// the root, so the root stays unparked and the next tick carries it on. Parking
// it would spend its one retry (parks.mjs holdKind) on an outage.
function outageReason(failed, number) {
  const dropped = failed && (isNetworkFailure(failed.error) || /provider reported transient/iu.test(failed.error));
  return dropped ? `${failed.node} lost its connection; #${number} stays as it was, and the next tick carries it on` : null;
}

// A run whose last route was not stop either used every step it had or
// failed in one; a fresh route says whether the root still waits for this
// queue. If so, the root is held quietly (holdIssue), so the next run that
// takes it starts fresh instead of picking it up mid-way, and nobody is
// asked. A route that stopped leaves the root as it is: it left this queue,
// or it is still here because GitHub's API budget ran low or GitHub lost the
// issue for a moment, and the next run takes it then. A worker whose own
// preflight failed (its worktree was not usable, or a read it makes failed)
// ran no step, which says nothing about the root, so the root stays unparked
// for the next tick, as it did when the queue's preflight ran before its pick
// and a failure took no root. `queueOf`, `parks` and `failedOf` are the
// tests' seams for the Project read, holdIssue's GitHub calls and the run
// log's failed step; close passes none.
export function settleRoot(root, seams = {}) {
  const { queueOf = readQueue, parks, failedOf = runFailedStep } = seams;
  const { queue, repository, dir, past, number, limit, max } = root;
  const failed = failedOf();
  const stays =
    stoppedReason(dir) ?? limitReason(limit) ?? preflightReason(failed, number) ?? outageReason(failed, number);
  if (stays !== null) {
    return { fields: { parked: false, issue: number, reason: stays }, code: 0 };
  }
  // A root this run could not read again for want of API budget is left
  // unparked, as a provider limit leaves it, for the next run to take.
  const unread = (reason) => ({ fields: { parked: false, issue: number, reason: `${reason}; the root stays unparked` }, code: 0 });
  const read = () => queueOf({ queue, repository, dir, only: number });
  const queued = unlessShort(read, unread);
  if (queued.fields) {
    return queued;
  }
  const { classified, verdicts } = queued;
  const fresh = routeRoot(queue, classified, verdicts, past, number, null, handoffReader(repository, number, classified));
  const decision = capped(queue, fresh, past.filter((step) => step.issue === number).length, max, failed);
  if (!decision.park) {
    return { fields: { parked: false, issue: number, reason: fresh.reason }, code: 0 };
  }
  // A hold that names the failed step and its error needs no pointer to the log.
  const why = decision.named ? decision.blocked : `${decision.blocked} Archon's log of that run says why.`;
  const held = holdIssue({ repository, issue: number, reason: why }, parks);
  const fields = { parked: held.ok, issue: number, reason: decision.blocked, problem: held.problem ?? "" };
  return { fields, code: held.ok ? 0 : 1 };
}

// The stages' discovery records go to the root as one comment, even when
// settling failed. A post that fails is a problem in the report, and the
// records stay in the run's artifacts. A run is posted once, so a run a
// provider limit paused leaves the post to the close Archon runs again on
// resume, which then carries the resumed stages' records too. Posted records
// move to discoveries-<root>, so a close Archon runs again does not read them
// as new.
function share({ queue, repository, dir, number, limit }) {
  if (limit) {
    return { discoveries: 0, problem: "" };
  }
  const folder = join(dir, "discoveries");
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  try {
    const shared = publishDiscoveries(runProcess, { repository, issue: number, queue, runId, folder, scratch: dir });
    setAside(folder, number);
    return { discoveries: shared.discoveries, problem: "" };
  } catch (error) {
    return { discoveries: 0, problem: `the discoveries stayed in ${folder}: ${error.message.trim()}` };
  }
}

// Moves a root's posted discoveries folder out of the stages' way. A folder
// already set aside for this root, from a close Archon ran again, is kept.
export function setAside(folder, number) {
  const aside = `${folder}-${number}`;
  if (existsSync(folder) && !existsSync(aside)) {
    renameSync(folder, aside);
  }
}

// The root the run closed, or why it took none, for report, which cannot
// read a failed close's output. A close Archon runs again on resume replaces
// its root's entry.
const ROOTS_FILE = "roots.json";

export function recordRoot(dir, closed) {
  const file = join(dir, ROOTS_FILE);
  const roots = existsSync(file) ? readJson(file) : [];
  const others = roots.filter((root) => root.issue !== closed.issue);
  writeJson(file, [...others, closed]);
}

// The Project snapshots that a run's steps saved under `dir` (queue.mjs
// takeSnapshot writes snapshot.json and annotated.json, about 3 MB each in
// December 2026), which only steps of the same run read. A run whose every
// pick found nothing (idle) or found another run of its queue at work (busy)
// drops them when it reports. Ticks like that fire several times an hour,
// and keeping their snapshots grew Archon's home by about 2 GB a day. A run
// that took or previewed a root, or closed none, keeps them for whoever
// later reads why it did what it did. A snapshot that cannot be removed is
// named on stderr and never fails the report.
const SNAPSHOT_FILES = new Set(["snapshot.json", "annotated.json"]);
const NOTHING_DONE = new Set(["idle", "busy"]);

function dropIdle(dir, closed) {
  if (closed.length === 0 || !closed.every(({ state }) => NOTHING_DONE.has(state))) {
    return;
  }
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && SNAPSHOT_FILES.has(entry.name)) {
      const path = join(entry.parentPath, entry.name);
      try {
        rmSync(path, { force: true });
      } catch (error) {
        process.stderr.write(`report kept ${path}: ${error.message.trim()}\n`);
      }
    }
  }
}

// After the step loop: settle the root, then let its branch go and post its
// discoveries, even when settling throws. Prints this root's steps. It reads
// what pick chose from pick.json, so it also reports a run that took no root.
// `--max-steps` is the queue's step limit (the steps loop's max_iterations).
// The run ends after close: the trigger's next fire takes the next root.
export function closeCommand({ dir, "max-steps": maxSteps }) {
  const max = Number(maxSteps);
  if (!Number.isInteger(max) || max < 1) {
    throw new Error(`close needs --max-steps, the queue's step limit, as a whole number; got ${maxSteps}`);
  }
  mkdirSync(dir, { recursive: true });
  const chosen = join(dir, "pick.json");
  const past = historyOf(join(dir, "history.json"));
  // close prints every field but the pick's state, which pick shows and
  // roots.json keeps for report.
  const done = (fields, code = 0, released = "") => {
    const { state, ...rest } = fields;
    const steps = past.filter((step) => step.issue === fields.issue);
    const shown = { discoveries: 0, ...rest, released, steps };
    recordRoot(dir, { state, ...shown });
    return { out: JSON.stringify(shown, null, 2), code };
  };
  if (!existsSync(chosen)) {
    return done({ state: "none", parked: false, issue: null, reason: "the run chose no root; its log says why" });
  }
  const { queue, repository, state, issue: number, reason } = readJson(chosen);
  if (state !== "picked") {
    return done({ state, parked: false, issue: number, reason: `${state}: ${reason}` });
  }
  // A log that cannot be read fails close like a settle that throws: the
  // branch still lets go, and the discoveries post as if no limit stopped it.
  let limit = null;
  let settled;
  let freed;
  let shared;
  try {
    limit = runLimitStop();
    // A step the outage stopped leaves close in the same outage, so it waits
    // for GitHub before it settles the root and posts the discoveries.
    if (isNetworkFailure(runFailedStep()?.error ?? "")) {
      waitOutOutage(reachGitHub);
    }
    settled = settleRoot({ queue, repository, dir, past, number, limit, max });
  } finally {
    freed = letGo(process.cwd());
    shared = share({ queue, repository, dir, number, limit });
  }
  const problem = [settled.fields.problem, freed.problem, shared.problem].filter(Boolean).join("; ");
  const fields = { state, ...settled.fields, discoveries: shared.discoveries, ...(problem ? { problem } : {}) };
  return done(fields, freed.problem || shared.problem ? 1 : settled.code, freed.released);
}

// The result of a run: the root it took, as its close reported it, or why it
// took none, and that root's issue as the list of roots.
// daily-review reads state idle or busy, the issue and a "#<n> is held"
// reason from every top-level output, and the roots list for the issue the
// run worked on. The root's full close is in roots.json.
// A run that found nothing to do also drops its Project snapshots (dropIdle).
export function reportCommand({ dir }) {
  const file = join(dir, ROOTS_FILE);
  const closed = existsSync(file) ? readJson(file) : [];
  dropIdle(dir, closed);
  const taken = closed.filter(({ state }) => state === "picked");
  const last = taken.at(-1) ?? closed.at(-1) ?? { state: "none", issue: null, reason: "the run took no root; its log says why" };
  const roots = taken.map(({ issue }) => issue);
  return JSON.stringify({ state: last.state, issue: last.issue, reason: last.reason, roots }, null, 2);
}
