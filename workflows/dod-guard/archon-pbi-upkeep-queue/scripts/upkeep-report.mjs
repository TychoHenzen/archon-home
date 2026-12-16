// The report node of pbi-upkeep-queue. It reads what the run did from the
// files its other nodes wrote, so it also reports a run whose nodes failed: a
// failed node leaves no output a later node may read, but its files stay.
//
// It runs with trigger_rule all_done, so it also runs when the run's dod-guard
// pin failed. With no pin file, dod-guard.mjs falls back to the owner's
// checkout, which a pinned run is meant never to read, and a checkout on a
// branch where its modules fail to load would crash the report and lose the
// reason the run stopped. So this script, unlike upkeep.mjs, imports only
// modules that load nothing from dod-guard, and upkeep-report.test.mjs runs it
// with no pin file to keep it so.
import process from "node:process";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { readPinProblem } from "../../archon-shared/scripts/dod-guard-copy.mjs";
import { appliedPath, collectedPath, preflightPath, readIfAny, writesOf } from "./run-files.mjs";

// Why the preflight stopped, or "": its own check's problem, or the pin's
// when the pin before it failed, so that the check never ran.
function preflightProblem(dir) {
  const checked = readIfAny(preflightPath(dir));
  const run = process.env.ARTIFACTS_DIR;
  return checked?.problem ?? (run ? readPinProblem(run) : "");
}

// What the run did, from the files the other nodes wrote.
export function reportCommand({ dir }) {
  const collected = readIfAny(collectedPath(dir));
  const applied = readIfAny(appliedPath(dir));
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? (preflightProblem(dir) || "collect did not finish; the run's log says why");
  if (state === "ready" && !applied?.finished) {
    reason = `${reason}; file did not finish, and the next run picks up what is left`;
  }
  return JSON.stringify({ state, reason, ...writesOf(applied ?? {}) }, null, 2);
}

runCli({ url: import.meta.url, name: "upkeep-report.mjs", commands: { report: reportCommand } });
