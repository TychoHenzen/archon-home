// When a pack that stays stuck raises an alert, what the alert says, and how
// the alert's run is started.

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MINUTE } from "./pack-copy.mjs";
import { BRANCH } from "./pack-forward.mjs";

export const ALERT_AFTER_MS = 2 * 60 * MINUTE;

// A stuck pack that is still stuck raises the alert again after this long.
export const ALERT_AGAIN_MS = 8 * 60 * MINUTE;

// The status file carries when the pack got stuck and when the owner was
// last told, across runs of every repository's queues. An alert that could
// not be started leaves alert-failed, so the next sync tries again.
export function nextStatus(previous, result, { at, alertFailed }) {
  if (result.outcome !== "problem") {
    return { at, outcome: result.outcome, problem: "", stuckSince: null, alertedAt: null };
  }
  const stuckSince = previous.problem ? (previous.stuckSince ?? at) : at;
  const alertedAt = alertFailed ? null : (previous.alertedAt ?? null);
  return { at, outcome: "problem", problem: result.problem, stuckSince, alertedAt };
}

export function alertDue(status, now) {
  if (status.outcome !== "problem" || !status.stuckSince) {
    return false;
  }
  const stuckFor = now - Date.parse(status.stuckSince);
  const sinceAlert = status.alertedAt ? now - Date.parse(status.alertedAt) : Number.POSITIVE_INFINITY;
  return stuckFor >= ALERT_AFTER_MS && sinceAlert >= ALERT_AGAIN_MS;
}

export function alertText(status, home) {
  return [
    `The live workflow pack at ${home} has not been updated from archon-home's ${BRANCH} on GitHub since ` +
      `${status.stuckSince}, because ${status.problem}.`,
    "Every queue keeps running on the pack as it is, so pull requests merged into archon-home since then are " +
      "not running anywhere.",
    `To fix it, commit, move or undo what is in the way, then run \`git -C ${home} pull --ff-only\`. The next ` +
      "queue tick does that by itself once nothing is in the way.",
  ].join("\n\n");
}

export async function startAlert(message, cwd) {
  const ask = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "ask.mjs")).href);
  const folder = ask.mainCheckout(cwd);
  return ask.startRun("pbi-queue-alert", ["repository=TychoHenzen/archon-home", "queue=pack", `message=${message}`], folder);
}
