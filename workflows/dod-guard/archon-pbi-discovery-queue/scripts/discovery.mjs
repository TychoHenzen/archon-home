// pbi-discovery-queue's script nodes. collect gathers the undecided records
// from the discoveries comments pbi queue runs left on their roots. apply
// carries out what the deciding session wrote: it checks every decision
// first, then files, tracks or drops each record, and writes each decision
// back into the comment its record came from. report reads what the run did
// from files, so it also reports a run whose nodes failed. The commands live
// in collect.mjs and apply.mjs; this file names them, with preflight and report.
import { existsSync, mkdirSync } from "node:fs";
import { checkoutReady } from "../../archon-pbi/scripts/checkout.mjs";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { applyCommand } from "./apply.mjs";
import { collectCommand } from "./collect.mjs";
import { appliedPath, collectedPath, readJson } from "./run-files.mjs";

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project is
// read here so a repository without one stops before the deciding session.
// `dod_guard` is the dod-guard export the pin step took for this run, which
// the deciding session reads.
function preflightCommand({ dir }) {
  const dodGuard = pinnedRoot();
  const repository = checkoutReady({ push: false });
  linkedProject(runProcess, repository);
  mkdirSync(dir, { recursive: true });
  return JSON.stringify({ repository, dod_guard: dodGuard });
}

// What the run did, from the files collect and apply wrote: a failed node
// leaves no output a later node may read, but its files stay.
function reportCommand({ dir }) {
  const collected = existsSync(collectedPath(dir)) ? readJson(collectedPath(dir)) : null;
  const applied = existsSync(appliedPath(dir)) ? readJson(appliedPath(dir)) : null;
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? "collect did not finish; the run's log says why";
  if (state === "ready" && applied === null) {
    reason = `${reason}; nothing was applied, so every record still waits`;
  }
  const empty = { filed: [], tracked: [], dropped: [], summary: "" };
  return JSON.stringify({ state, reason, ...empty, ...(applied ?? {}) }, null, 2);
}

runCli({
  url: import.meta.url,
  name: "discovery.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    apply: applyCommand,
    report: reportCommand,
  },
});
