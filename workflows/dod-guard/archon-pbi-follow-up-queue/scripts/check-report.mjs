// The report node of the follow-up queue and of the worker run it starts. It
// reads what the run did from the files collect, work and apply wrote, so it
// also reports a run whose nodes failed: a failed node leaves no output a
// later node may read, but its files stay.
//
// It runs with trigger_rule all_done, so it also runs when the run's dod-guard
// pin failed. With no pin file, dod-guard.mjs falls back to the owner's
// checkout, which a pinned run is meant never to read, and a checkout on a
// branch where its modules fail to load would crash the report. So this
// script, unlike check.mjs, imports only modules that load nothing from
// dod-guard, and check-report.test.mjs runs it with no pin file to keep it so.
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { appliedPath, collectedPath, readIfAny, workPath } from "./run-files.mjs";

const EMPTY = { closed: [], asked: [], waiting: [], problems: [], summary: "" };

// What collect found, and what became of it: the worker run that checks the
// follow-ups, or that nothing was applied.
function reasonOf({ collected, applied, worked }) {
  const found = collected?.reason ?? "collect did not finish; the run's log says why";
  if (worked?.outcome === "started") {
    return `${found}; worker run ${worked.run} checks them in a worktree of its own`;
  }
  const unapplied = collected?.state === "ready" && applied === null;
  return unapplied ? `${found}; nothing was applied, so every follow-up is checked again on the next run` : found;
}

// What the run did, from the files collect and apply wrote.
export function reportCommand({ dir }) {
  const files = {
    collected: readIfAny(collectedPath(dir)),
    applied: readIfAny(appliedPath(dir)),
    worked: readIfAny(workPath(dir)),
  };
  // A tick that gave up for its worktree is busy, as a tick short of API
  // budget or memory is, so daily-review counts it as a tick given up and not
  // as a failure; every follow-up waits for the next tick.
  if (files.worked?.outcome === "gave-up") {
    return JSON.stringify({ state: "busy", reason: files.worked.reason, ...EMPTY }, null, 2);
  }
  const state = files.collected?.state ?? "failed";
  return JSON.stringify({ state, reason: reasonOf(files), ...EMPTY, ...(files.applied ?? {}) }, null, 2);
}

runCli({ url: import.meta.url, name: "check-report.mjs", commands: { report: reportCommand } });
