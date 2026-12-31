// The queues' close node: settling the root a run took, letting its branch go,
// and posting the discoveries its stages recorded. The report of what the run
// did is pbi-report.mjs, which loads no dod-guard.
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isNetworkFailure, reachGitHub, waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { unlessDeferred } from "../../archon-shared/scripts/project-changed.mjs";
import { letGo } from "./checkout.mjs";
import { publishDiscoveries, runProcess } from "./discoveries.mjs";
import { holdIssue } from "./hold.mjs";
import { runFailedStep, runLimitStop, waitReason } from "./limit.mjs";
import { historyOf, readJson } from "./pbi-io.mjs";
import { handoffReader } from "./pbi-route.mjs";
import { readQueue } from "./queue.mjs";
import { recordRoot } from "./roots.mjs";
import { capped, routeRoot } from "./route.mjs";
import { assessGh, read, sleep } from "./assess-reads.mjs";
import { partly, unresolvedThreads } from "./assess-reading.mjs";
import { fewerReviewFindings } from "./route-settle.mjs";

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
// it would spend its one retry (parks.mjs holdKind) on an outage. A provider
// process that died is such a loss too: on 2026-12-28 Windows ran out of
// virtual memory, Codex "exited (9) before completing" in the same second
// that two other programs crashed, and write-off #94 was parked for it.
// ASSUMPTION: Archon words every provider process that ends mid-step as
// "Provider plugin <name> exited (<code>) before completing".
const PROVIDER_LOST = /provider reported transient|provider plugin \S+ exited \(\S+\) before completing/iu;

function outageReason(failed, number) {
  const dropped = failed && (isNetworkFailure(failed.error) || PROVIDER_LOST.test(failed.error));
  return dropped ? `${failed.node} lost its connection; #${number} stays as it was, and the next tick carries it on` : null;
}

// The root's route once the run is over, read from the queue's fresh classification.
function freshRoute({ classified, verdicts }, { queue, repository, number, past }) {
  const handoffOf = handoffReader(repository, number, classified);
  return routeRoot(queue, classified, { readiness: verdicts, history: past, issue: number, handoffOf });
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
  const { queueOf = readQueue, parks, failedOf = runFailedStep, reviewProgressOf = reviewProgress } = seams;
  const { queue, repository, dir, number, limit } = root;
  const failed = failedOf();
  const stays = staysReason({ dir, limit, failed, number });
  if (stays !== null) {
    return left(number, stays);
  }
  // A root this run could not read again, for want of API budget or because
  // the Project changed during the read (project-changed.mjs), is left
  // unparked, as a provider limit leaves it, for the next run to take.
  const unread = (reason) => left(number, `${reason}; the root stays unparked`);
  const read = () => queueOf({ queue, repository, dir, only: number });
  const queued = unlessDeferred(read, unread);
  return queued.fields ? queued : holdOrLeave(root, { queued, failed, parks, reviewProgressOf });
}

const left = (number, reason) => ({ fields: { parked: false, issue: number, reason }, code: 0 });

function staysReason({ dir, limit, failed, number }) {
  return stoppedReason(dir) ?? limitReason(limit) ?? preflightReason(failed, number) ?? outageReason(failed, number);
}

// The fresh route and the step cap decide whether the root is held for its
// next run or left as it is.
// A bounded worker may yield to the next tick, but only on fresh GitHub
// evidence that an original finding was resolved. No-progress failures keep
// the existing hold; never run another formal review to obtain progress.
export function reviewProgress({ repository, number, last }, readFacts = (input) => read(input, assessGh(), sleep)) {
  try {
    const facts = readFacts({ repository, issue: number, build: "plain", chose: "fix-pr-review" });
    const pull = facts.pulls[0];
    if (facts.pulls.length !== 1 || facts.branches.length !== 1 || pull.number !== last.pull_request ||
      pull.headRefOid !== facts.branches[0].sha || partly(pull, facts.checks)) return false;
    const open = unresolvedThreads(pull);
    return open !== null && fewerReviewFindings(last.finding_ids, open.join(" "));
  } catch {
    return false;
  }
}

export function continuingReview(root, failed, fresh, reviewProgressOf) {
  const { queue, repository, past, number, max } = root;
  const steps = past.filter((step) => step.issue === number);
  const last = steps.at(-1);
  return queue === "merge" && !failed && steps.length >= max && fresh.action === "assess" &&
    last?.owner === "fix-pr-review" && last.outcome === "advanced" && last.finding_ids &&
    reviewProgressOf({ repository, number, last });
}

function holdOrLeave(root, { queued, failed, parks, reviewProgressOf }) {
  const { queue, repository, past, number, max } = root;
  const fresh = freshRoute(queued, { queue, repository, number, past });
  if (continuingReview(root, failed, fresh, reviewProgressOf)) {
    return left(number, "Original review findings made verified progress; the next merge tick continues the same review.");
  }
  const decision = capped(queue, fresh, { steps: past.filter((step) => step.issue === number).length, max, failed });
  if (!decision.park) {
    return left(number, fresh.reason);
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

// After the step loop: settle the root, then let its branch go and post its
// discoveries, even when settling throws. Prints this root's steps. It reads
// what pick chose from pick.json, so it also reports a run that took no root.
// `--max-steps` is the queue's step limit (the steps loop's max_iterations).
// The run ends after close: the trigger's next fire takes the next root.
export function closeCommand({ dir, "max-steps": maxSteps }) {
  const max = stepLimit(maxSteps);
  mkdirSync(dir, { recursive: true });
  const chosen = join(dir, "pick.json");
  const past = historyOf(join(dir, "history.json"));
  const done = reporter(dir, past);
  if (!existsSync(chosen)) {
    return done({ state: "none", parked: false, issue: null, reason: "the run chose no root; its log says why" });
  }
  const { queue, repository, state, issue: number, reason } = readJson(chosen);
  if (state !== "picked") {
    return done({ state, parked: false, issue: number, reason: `${state}: ${reason}` });
  }
  return closePicked({ queue, repository, state, dir, past, number, max }, done);
}

// A step the outage stopped leaves close in the same outage, so it waits for
// GitHub before it settles the root and posts the discoveries.
function settleAfterOutage(root) {
  if (isNetworkFailure(runFailedStep()?.error ?? "")) {
    waitOutOutage(reachGitHub);
  }
  return settleRoot(root);
}

function stepLimit(maxSteps) {
  const max = Number(maxSteps);
  if (!Number.isInteger(max) || max < 1) {
    throw new Error(`close needs --max-steps, the queue's step limit, as a whole number; got ${maxSteps}`);
  }
  return max;
}

// close prints every field but the pick's state, which pick shows and
// roots.json keeps for report.
function reporter(dir, past) {
  return (fields, code = 0, released = "") => {
    const { state, ...rest } = fields;
    const steps = past.filter((step) => step.issue === fields.issue);
    const shown = { discoveries: 0, ...rest, released, steps };
    recordRoot(dir, { state, ...shown });
    return { out: JSON.stringify(shown, null, 2), code };
  };
}

// A root was picked: settle it, let its branch go and post its discoveries.
function closePicked({ queue, repository, state, dir, past, number, max }, done) {
  // A log that cannot be read fails close like a settle that throws: the
  // branch still lets go, and the discoveries post as if no limit stopped it.
  let limit = null;
  let settled;
  let freed;
  let shared;
  try {
    limit = runLimitStop();
    settled = settleAfterOutage({ queue, repository, dir, past, number, limit, max });
  } finally {
    freed = letGo(process.cwd(), dir);
    shared = share({ queue, repository, dir, number, limit });
  }
  const problem = [settled.fields.problem, freed.problem, shared.problem].filter(Boolean).join("; ");
  const fields = { state, ...settled.fields, discoveries: shared.discoveries, ...(problem ? { problem } : {}) };
  return done(fields, freed.problem || shared.problem ? 1 : settled.code, freed.released);
}
