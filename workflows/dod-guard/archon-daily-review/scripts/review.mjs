// daily-review's script nodes. collect reads what Archon ran in the last day,
// the failed runs nothing has picked up, every parked issue on the bound
// repositories and every trigger binding, into digest.json. One fresh session
// reads the digest and writes decisions.json. apply checks each action in it
// against the digest (decisions.mjs) and against live state just before its
// write, refuses one that is wrong or no longer holds, and makes the rest.
// report reads the files, so it also reports a run whose nodes failed. collect
// and apply are in collect.mjs and apply.mjs.
import { existsSync } from "node:fs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { applyCommand } from "./apply.mjs";
import { collectCommand } from "./collect.mjs";
import { text } from "./decisions.mjs";
import { files, readJson } from "./run-files.mjs";

function readIfThere(path) {
  if (!existsSync(path)) return null;
  try {
    return readJson(path);
  } catch {
    return null;
  }
}

const listOr = (value) => (Array.isArray(value) ? value : []);

// What the run found and did, from the files the nodes wrote: a failed node
// leaves no output a later node may read, but its files stay.
export function reportOf(dir) {
  const collected = readIfThere(files.collected(dir));
  const decisions = readIfThere(files.decisions(dir));
  const applied = readIfThere(files.applied(dir));
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? "collect did not finish; the run's log says why";
  if (state === "ready" && decisions === null) {
    reason = `${reason}; the review session wrote no readable decisions`;
  } else if (state === "ready" && applied === null) {
    reason = `${reason}; nothing was applied`;
  }
  if (applied?.problem) {
    reason = `${reason}; apply wrote nothing: ${applied.problem}`;
  }
  return {
    state,
    reason,
    applied: listOr(applied?.applied),
    refused: listOr(applied?.refused),
    failed: listOr(applied?.failed),
    findings: listOr(decisions?.findings),
    owner: listOr(decisions?.owner),
    summary: text(decisions?.summary),
  };
}

runCli({
  url: import.meta.url,
  name: "review.mjs",
  required: ["dir"],
  commands: {
    collect: collectCommand,
    apply: applyCommand,
    report: ({ dir }) => JSON.stringify(reportOf(dir), null, 2),
  },
});
