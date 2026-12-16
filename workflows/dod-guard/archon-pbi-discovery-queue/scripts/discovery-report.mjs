// The report node of the discovery queue and of the worker run it starts. It
// reads what the run did from the files collect, work and apply wrote, so it
// also reports a run whose nodes failed: a failed node leaves no output a
// later node may read, but its files stay.
//
// It runs with trigger_rule all_done, so it also runs when the run's dod-guard
// pin failed. With no pin file, dod-guard.mjs falls back to the owner's
// checkout, which a pinned run is meant never to read, and a checkout on a
// branch where its modules fail to load would crash the report. So this
// script, unlike discovery.mjs, imports only modules that load nothing from
// dod-guard, and discovery-report.test.mjs runs it with no pin file to keep
// it so.
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { appliedPath, collectedPath, readIfAny, workPath } from "./run-files.mjs";

// What the run did, from the files collect and apply wrote.
export function reportCommand({ dir }) {
  const collected = readIfAny(collectedPath(dir));
  const applied = readIfAny(appliedPath(dir));
  const worked = readIfAny(workPath(dir));
  // A tick that gave up for its worktree is busy, as a tick short of API
  // budget or memory is, so daily-review counts it as a tick given up and not
  // as a failure; every record waits for the next tick.
  if (worked?.outcome === "gave-up") {
    return JSON.stringify({ state: "busy", reason: worked.reason, filed: [], tracked: [], dropped: [], summary: "" }, null, 2);
  }
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? "collect did not finish; the run's log says why";
  if (worked?.outcome === "started") {
    reason = `${reason}; worker run ${worked.run} decides them in a worktree of its own`;
  } else if (state === "ready" && applied === null) {
    reason = `${reason}; nothing was applied, so every record still waits`;
  }
  const empty = { filed: [], tracked: [], dropped: [], summary: "" };
  return JSON.stringify({ state, reason, ...empty, ...(applied ?? {}) }, null, 2);
}

runCli({ url: import.meta.url, name: "discovery-report.mjs", commands: { report: reportCommand } });
