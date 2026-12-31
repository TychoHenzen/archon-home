// pbi-follow-up-queue's script nodes. collect finds the follow-up issues
// whose followed issue has closed. The worker run then moves to the default
// branch (base), runs each follow-up's command (execute), and, after a
// session judges the output, apply closes the follow-up or asks the owner.
// The commands live in collect.mjs, execute.mjs and apply.mjs; this file names
// them, with preflight and the worker's. The report node is not here: it runs
// after a failed dod-guard pin, so it has a script of its own that loads none
// of the modules these commands load (check-report.mjs).
import { mkdirSync } from "node:fs";
import { checkoutReady, repositoryReady } from "../../archon-pbi/scripts/checkout.mjs";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { applyCommand } from "./apply.mjs";
import { collectCommand } from "./collect.mjs";
import { executeCommand } from "./execute.mjs";
import { validateCommand } from "./verdict-files.mjs";
import { adoptCommand, baseCommand, workCommand } from "./check-worker.mjs";

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project is
// read here so a repository without one stops before the judging session, and
// apply sets a closed follow-up Done on it. `dod_guard` is the dod-guard
// export the pin step took for this run, which the judging session reads. The
// tick (--in-place=true) runs in the repository's own checkout with no
// worktree, since it only reads GitHub; the worker run it starts proves its
// own worktree (archon-shared/scripts/worker.mjs).
function preflightCommand({ dir, "in-place": inPlace = "false" }) {
  const dodGuard = pinnedRoot();
  const repository = flagOption(inPlace, "--in-place") ? repositoryReady() : checkoutReady({ push: false });
  linkedProject(runProcess, repository);
  mkdirSync(dir, { recursive: true });
  return JSON.stringify({ repository, dod_guard: dodGuard });
}

runCli({
  url: import.meta.url,
  name: "check.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    execute: executeCommand,
    validate: validateCommand,
    apply: applyCommand,
    adopt: adoptCommand,
    base: baseCommand,
    work: workCommand,
  },
});
