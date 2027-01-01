// What a stage's result means for its root: park it or go on, also when the
// run ends while it still holds the root.

import { stageName, openingStageName } from "./route-stages.mjs";
import { park, oneLine } from "./route-text.mjs";
import { hasReviewProgress } from "./review-progress-rules.mjs";

const advancedTwice = (step, previous) => step.outcome === "advanced" && previous.outcome === "advanced";
const sameStage = (step, previous) => previous.issue === step.issue && previous.owner === step.owner;

function repeated(step, previous) {
  return previous !== undefined && !step.note && advancedTwice(step, previous)
    && sameStage(step, previous) && !hasReviewProgress(step, previous);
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

// A capped run either names its failed step or points to Archon's run log.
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
