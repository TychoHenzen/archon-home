// What a stage's result means for its root: park it or go on, also when the
// run ends while it still holds the root.

import { stageName, openingStageName } from "./route-stages.mjs";
import { park, oneLine } from "./route-text.mjs";

const advancedTwice = (step, previous) => step.outcome === "advanced" && previous.outcome === "advanced";
const sameStage = (step, previous) => previous.issue === step.issue && previous.owner === step.owner;

// The same stage advancing the same root twice in a row moved nothing the
// queue can see, so a third run would only repeat it. A step that ran with a
// note (the resolver's fix or the owner's answer) was a new attempt, not a
// repeat: the next route judges from GitHub whether it landed.
const fullHead = (sha) => typeof sha === "string" && /^[0-9a-f]{40}$/u.test(sha);

// A new failed head still needs repair, but the prior stage changed something.
function newRepairHead(step, previous) {
  return step.owner === "repair-check" && Number.isInteger(step.pull_request) && step.pull_request > 0
    && step.pull_request === previous.pull_request && fullHead(step.head_sha)
    && fullHead(previous.head_sha) && step.head_sha !== previous.head_sha;
}

// A smaller provider-read unresolved set is genuine remediation progress,
// even while the next stage is still fix-pr-review. Same/no set is not proof.
export function fewerReviewFindings(before, after) {
  const old = String(before ?? "").trim().split(/\s+/u).filter(Boolean);
  const next = String(after ?? "").trim().split(/\s+/u).filter(Boolean);
  const valid = (ids) => ids.every((id) => /^GH-[1-9]\d*$/u.test(id)) && new Set(ids).size === ids.length;
  return valid(old) && valid(next) && next.length < old.length && next.every((id) => old.includes(id));
}

function newFixProgress(step, previous) {
  return step.owner === "fix-pr-review" && Number.isInteger(step.pull_request) && step.pull_request > 0 &&
    step.pull_request === previous.pull_request && fewerReviewFindings(previous.finding_ids, step.finding_ids);
}
function newProgress(step, previous) {
  return newRepairHead(step, previous) || newFixProgress(step, previous);
}

function repeated(step, previous) {
  return previous !== undefined && !step.note && advancedTwice(step, previous)
    && sameStage(step, previous) && !newProgress(step, previous);
}

const hold = (blocked, unblocksWhen) => ({ park: true, blocked, unblocks_when: unblocksWhen });

function leftoverHold(step, kept) {
  const left =
    `${openingStageName(step.owner)} stopped on #${step.issue} and left changes it had not committed. ` +
    `The workflow saved them as commit ${kept.sha.slice(0, 7)} on branch ${kept.branch}.`;
  const reason = step.outcome === "blocked" ? ` The stage reported: ${oneLine(step.blocked, "")}` : "";
  return hold(`${left}${reason}`, "Someone reads that commit and decides what to keep.");
}

function stoppedHold(step) {
  return hold(
    oneLine(step.blocked, `${openingStageName(step.owner)} stopped on #${step.issue} without saying why.`),
    oneLine(step.unblocks_when, "Someone reads the run's log to find what stopped the stage, and clears it."),
  );
}

function repeatedHold(step) {
  return hold(
    `${openingStageName(step.owner)} ran twice in a row on #${step.issue} and reported progress both times, ` +
      "but GitHub shows the issue still waiting for the same stage, so a third run would only repeat the work.",
    "Someone reads the two runs' logs to see why the progress does not show on GitHub, and fixes that.",
  );
}

// `kept` is the commit that saved what the stage left uncommitted and the
// kept/ branch that holds it (kept.mjs), or null. Leftovers park the root
// whatever the stage reported: only a person can tell work from debris.
export function settle(step, history, kept = null) {
  if (kept) {
    return leftoverHold(step, kept);
  }
  if (step.outcome === "blocked") {
    return stoppedHold(step);
  }
  return repeated(step, history.at(-1)) ? repeatedHold(step) : { park: false };
}

// The hold on a root whose step failed before the run used all its steps.
function cutShortHold(queue, last, { steps, waits, failed }) {
  if (failed?.node) {
    const error = failed.error || "Archon recorded no error for it";
    const blocked =
      `Step ${failed.node} of the ${queue} queue's run failed on #${last.issue}: ${error}. ` +
      `The run had finished ${steps} steps, and ${waits}`;
    return { park: true, named: true, blocked, unblocks_when: `Someone fixes what made ${failed.node} fail.` };
  }
  return hold(
    `A step of the ${queue} queue's run failed on #${last.issue} after ${steps} finished steps, and ${waits}`,
    "Someone reads the run's log to find the step that failed and why, and fixes that.",
  );
}

// A run that ended still holding its root, out of steps or on a failed one,
// could not finish it, and the next run would start the same way. `last` is
// the fresh route after the loop; `steps` counts the finished steps and `max`
// is the queue's step limit. A failed step records nothing, so fewer finished
// steps than the limit means the run ended on a failure. `failed` is that
// step and Archon's error for it (limit.mjs failedStep), or null when the
// run's log names none; the hold then says the step and the error first,
// and `named` tells close that the hold needs no pointer to the log.
export function capped(queue, last, { steps, max, failed = null }) {
  if (last.action === "stop") {
    return { park: false };
  }
  const waits = `the issue still waits for ${stageName(last.action)}${last.reason ? ` (${last.reason})` : ""}.`;
  if (steps < max) {
    return cutShortHold(queue, last, { steps, waits, failed });
  }
  return hold(
    `The ${queue} queue's run used all ${steps} of its steps on #${last.issue}, and ${waits}`,
    "Someone reads the run's log to see why the steps did not finish the issue.",
  );
}
