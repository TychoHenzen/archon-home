// What a stage's result means for its root: park it or go on, also when the
// run ends while it still holds the root.

import { stageName, openingStageName } from "./route-stages.mjs";
import { park, oneLine } from "./route-text.mjs";

// The same stage advancing the same root twice in a row moved nothing the
// queue can see, so a third run would only repeat it. A step that ran with a
// note (the resolver's fix or the owner's answer) was a new attempt, not a
// repeat: the next route judges from GitHub whether it landed.
function repeated(step, previous) {
  return (
    previous !== undefined &&
    !step.note &&
    step.outcome === "advanced" &&
    previous.outcome === "advanced" &&
    previous.issue === step.issue &&
    previous.owner === step.owner
  );
}

// `kept` is the commit that saved what the stage left uncommitted and the
// kept/ branch that holds it (kept.mjs), or null. Leftovers park the root
// whatever the stage reported: only a person can tell work from debris.
export function settle(step, history, kept = null) {
  const stage = openingStageName(step.owner);
  if (kept) {
    const left =
      `${stage} stopped on #${step.issue} and left changes it had not committed. ` +
      `The workflow saved them as commit ${kept.sha.slice(0, 7)} on branch ${kept.branch}.`;
    const reason = step.outcome === "blocked" ? ` The stage reported: ${oneLine(step.blocked, "")}` : "";
    return {
      park: true,
      blocked: `${left}${reason}`,
      unblocks_when: "Someone reads that commit and decides what to keep.",
    };
  }
  if (step.outcome === "blocked") {
    return {
      park: true,
      blocked: oneLine(step.blocked, `${stage} stopped on #${step.issue} without saying why.`),
      unblocks_when: oneLine(step.unblocks_when, "Someone reads the run's log to find what stopped the stage, and clears it."),
    };
  }
  if (repeated(step, history.at(-1))) {
    return {
      park: true,
      blocked:
        `${stage} ran twice in a row on #${step.issue} and reported progress both times, ` +
        "but GitHub shows the issue still waiting for the same stage, so a third run would only repeat the work.",
      unblocks_when: "Someone reads the two runs' logs to see why the progress does not show on GitHub, and fixes that.",
    };
  }
  return { park: false };
}

// A run that ended still holding its root, out of steps or on a failed one,
// could not finish it, and the next run would start the same way. `last` is
// the fresh route after the loop; `steps` counts the finished steps and `max`
// is the queue's step limit. A failed step records nothing, so fewer finished
// steps than the limit means the run ended on a failure. `failed` is that
// step and Archon's error for it (limit.mjs failedStep), or null when the
// run's log names none; the hold then says the step and the error first,
// and `named` tells close that the hold needs no pointer to the log.
export function capped(queue, last, steps, max, failed = null) {
  if (last.action === "stop") {
    return { park: false };
  }
  const waits = `the issue still waits for ${stageName(last.action)}${last.reason ? ` (${last.reason})` : ""}.`;
  if (steps < max && failed?.node) {
    const error = failed.error || "Archon recorded no error for it";
    return {
      park: true,
      named: true,
      blocked:
        `Step ${failed.node} of the ${queue} queue's run failed on #${last.issue}: ${error}. ` +
        `The run had finished ${steps} steps, and ${waits}`,
      unblocks_when: `Someone fixes what made ${failed.node} fail.`,
    };
  }
  if (steps < max) {
    return {
      park: true,
      blocked: `A step of the ${queue} queue's run failed on #${last.issue} after ${steps} finished steps, and ${waits}`,
      unblocks_when: "Someone reads the run's log to find the step that failed and why, and fixes that.",
    };
  }
  return {
    park: true,
    blocked: `The ${queue} queue's run used all ${steps} of its steps on #${last.issue}, and ${waits}`,
    unblocks_when: "Someone reads the run's log to see why the steps did not finish the issue.",
  };
}
