// pbi-upkeep-queue's script nodes. It files the repository's open Dependabot
// alerts as Backlog PBIs on its linked Project, one issue per package and
// manifest, so the pbi queues refine, build and merge each upgrade. No model
// session runs: collect plans from GitHub, file makes the writes, and report
// reads what the run did from files, so it also reports a run whose nodes
// failed. collect.mjs and file.mjs hold those two nodes, and alerts.mjs what an
// alert is and which ones are tracked.
//
// An alert is tracked once a pbi-upkeep issue carries its marker. The marker
// goes in the issue body, which covers a pass that stopped right after the
// create, and in a comment the queue posts, which stays when refinement
// rewrites the body. An alert marked on any issue, open or closed, is never
// filed again: a person or a queue closed that issue on purpose, and
// dismissing the alert on GitHub is how to drop it for good.
import { mkdirSync } from "node:fs";
import process from "node:process";
import { repositoryReady } from "../../archon-pbi/scripts/checkout.mjs";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { readPinProblem } from "../../archon-shared/scripts/dod-guard-copy.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { readAlerts } from "./alerts.mjs";
import { collectCommand } from "./collect.mjs";
import { fileCommand, writesOf } from "./file.mjs";
import { appliedPath, collectedPath, preflightPath, readIfAny, writeJson } from "./run-files.mjs";

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project and
// the alerts are read here, so a repository the run cannot file for stops
// first. The problem is also written to preflight.json for report. The run
// must hold a dod-guard pin, which its preflight takes first. It runs in the
// repository's own checkout with no worktree: it reads and writes GitHub only,
// so it has nothing to build a worktree for (archon-shared/scripts/worker.mjs).
function preflightCommand({ dir }) {
  mkdirSync(dir, { recursive: true });
  try {
    pinnedRoot();
    const repository = repositoryReady();
    waitOutOutage(() => {
      linkedProject(runProcess, repository);
      readAlerts(runProcess, repository);
    });
    writeJson(preflightPath(dir), { repository, problem: "" });
    return JSON.stringify({ repository });
  } catch (error) {
    writeJson(preflightPath(dir), { repository: "", problem: error.message });
    throw error;
  }
}

// Why the preflight stopped, or "": its own check's problem, or the pin's
// when the pin before it failed, so that the check never ran.
function preflightProblem(dir) {
  const checked = readIfAny(preflightPath(dir));
  const run = process.env.ARTIFACTS_DIR;
  return checked?.problem ?? (run ? readPinProblem(run) : "");
}

// What the run did, from the files the other nodes wrote: a failed node
// leaves no output a later node may read, but its files stay.
function reportCommand({ dir }) {
  const collected = readIfAny(collectedPath(dir));
  const applied = readIfAny(appliedPath(dir));
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? (preflightProblem(dir) || "collect did not finish; the run's log says why");
  if (state === "ready" && !applied?.finished) {
    reason = `${reason}; file did not finish, and the next run picks up what is left`;
  }
  return JSON.stringify({ state, reason, ...writesOf(applied ?? {}) }, null, 2);
}

runCli({
  url: import.meta.url,
  name: "upkeep.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    file: fileCommand,
    report: reportCommand,
  },
});
