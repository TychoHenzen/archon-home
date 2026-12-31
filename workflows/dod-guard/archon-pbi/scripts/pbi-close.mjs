// Settle a run's root, release its branch and post stage discoveries.
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isNetworkFailure, reachGitHub, waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { letGo } from "./checkout.mjs";
import { publishDiscoveries, runProcess } from "./discoveries.mjs";
import { runFailedStep, runLimitStop } from "./limit.mjs";
import { historyOf, readJson } from "./pbi-io.mjs";
import { recordRoot } from "./roots.mjs";
import { settleRoot } from "./pbi-settle-root.mjs";
export { continuingReview, reviewProgress } from "./review-progress.mjs";
export { settleRoot } from "./pbi-settle-root.mjs";

// Keep discovery records for a later close when posting cannot complete.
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
