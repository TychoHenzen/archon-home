// pbi-upkeep-queue's script nodes. It files the repository's open Dependabot
// alerts as Backlog PBIs on its linked Project, one issue per package and
// manifest (several parts when the alerts pass 4000 characters), so the pbi
// queues refine, build and merge each upgrade. No model session runs: collect plans from
// GitHub, file makes the writes, and report reads what the run did from files,
// so it also reports a run whose nodes failed. collect.mjs and file.mjs hold those two nodes, and alerts.mjs what an
// alert is and which ones are tracked. The report node is not here: it runs
// after a failed dod-guard pin, so it has a script of its own that loads none
// of the modules these commands load (upkeep-report.mjs).
//
// An alert is tracked once a pbi-upkeep issue carries its marker. The marker
// goes in the issue body, which covers a pass that stopped right after the
// create, and in a comment the queue posts, which stays when refinement
// rewrites the body. An alert marked on any issue, open or closed, is never
// filed again: a person or a queue closed that issue on purpose, and
// dismissing the alert on GitHub is how to drop it for good.
import { mkdirSync } from "node:fs";
import { repositoryReady } from "../../archon-pbi/scripts/checkout.mjs";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { readAlerts } from "./alerts.mjs";
import { collectCommand } from "./collect.mjs";
import { fileCommand } from "./file.mjs";
import { preflightPath, writeJson } from "./run-files.mjs";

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

runCli({
  url: import.meta.url,
  name: "upkeep.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    file: fileCommand,
  },
});
