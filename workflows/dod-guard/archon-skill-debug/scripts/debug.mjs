#!/usr/bin/env node
// The deterministic steps of the skill-debug workflow. Facts about past runs
// come only from skill-debug's own find-runs.mjs and extract-run.mjs; this
// script chooses which runs to pull, checks every finding cites a step that
// exists, and verifies and commits each accepted edit.
//
//   target  --dir --repo --skill=<name>                  find the skill's SKILL.md in the checkout
//   gather  --dir --skill --days --runs --scripts=<dir>  pull traces into the artifacts
//   options --dir --repo                                 validate findings.json; print the form
//   approve --dir --repo --answer=<json>                 record the answer, queue the first finding
//   advance --dir --repo                                 verify the edit, commit or revert it, queue
//                                                        the next; exit 0 once none is left
//   report  --dir                                        write and print the pull request body
//
// The contrastive mode reads a stage's past runs from archon.db instead, and
// ends in a report:
//
//   pair     --dir --stage=<node id> [--db=<archon.db>]  pull the newest clean and rework run's traces
//   contrast --dir                                       validate contrast.json; write and print the report
//
// Exit 2 on any error.
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { contrast } from "./contrast.mjs";
import { advance, approve } from "./edits.mjs";
import { options } from "./findings.mjs";
import { gather, target } from "./gather.mjs";
import { pair } from "./pair.mjs";
import { report } from "./report.mjs";
import { prepareScope } from "./scope.mjs";

export { bareName, NONE } from "./common.mjs";
export { CONFIDENCES, contrast, VERDICTS } from "./contrast.mjs";
export { advance, approve } from "./edits.mjs";
export { CAUSES, options } from "./findings.mjs";
export { gather, indexRows, target } from "./gather.mjs";
export { pair } from "./pair.mjs";
export { report } from "./report.mjs";
export { classify, stageRuns } from "./stage-runs.mjs";

runCli({
  url: import.meta.url,
  name: "debug",
  required: ["dir"],
  commands: {
    scope: prepareScope,
    target: (args) => target(args),
    gather: (args) => gather(args),
    options: (args) => JSON.stringify(options(args)),
    approve: (args) => JSON.stringify(approve(args)),
    advance: (args) => ({ out: "", code: advance(args) ? 0 : 1 }),
    report: (args) => report(args).trimEnd(),
    pair: (args) => pair(args),
    contrast: (args) => contrast(args).trimEnd(),
  },
});
