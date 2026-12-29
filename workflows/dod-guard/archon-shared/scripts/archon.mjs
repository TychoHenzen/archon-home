// Reading Archon's own --json replies, which every archon-* script that asks
// Archon about runs, projects or workflows shares.
import { replyLine } from "./reply-line.mjs";

export function namedWorkflowCommands(run) {
  const reply = run("archon", ["version"]);
  const version = /^Archon CLI v(\d+)\.(\d+)\./mu.exec(reply.stdout ?? "");
  if (reply.status !== 0 || !version) throw new Error("could not read the Archon CLI version");
  return Number(version[1]) > 0 || Number(version[2]) >= 20;
}

export function workflowRunAction(run, action, id, ...options) {
  const modern = namedWorkflowCommands(run);
  const target = modern ? ["--run", id] : [id];
  if (!modern && action === "resume") target.push("--detach");
  return ["workflow", action, ...target, ...options];
}

// Archon 0.20 names the receipt and the binding of `trigger
// recover-preparation` by flag too, and refuses them as bare words with
// "does not apply to this command". The bare words stayed in lost-starts.mjs
// after the upgrade, so no lost start was reset until 2026-12-28.
// ASSUMPTION: the release that named the run of a workflow command by flag
// is the one that named these, since both changed between 0.19.0 and 0.20.2.
export function recoverPreparationAction(run, { receipt, binding, owner }) {
  const target = namedWorkflowCommands(run) ? ["--receipt", receipt, "--binding", binding] : [receipt, binding];
  return ["trigger", "recover-preparation", ...target, "--owner", owner, "--yes"];
}

// Archon's --json mode reports a failed command as {"ok": false, "error"},
// with exit 1 for an unknown run but exit 0 for a bad --limit, so the exit
// code alone does not say whether the call worked. Its run listing also
// refuses a working folder that is not a git repository, even with --all;
// the workflows that list runs start in a checkout, which is one.
//
// A refusal throws an error whose `archonError` is Archon's own error text,
// such as "not_found" for a run it has no record of, so a caller can tell
// "Archon says no such run" from "Archon could not be read".
export function archonJson(run, args) {
  const reply = run("archon", args);
  const fail = (problem, archonError = null) => {
    const error = new Error(`archon ${args.slice(0, 2).join(" ")} failed: ${problem}`);
    error.archonError = archonError;
    throw error;
  };
  let parsed;
  try {
    parsed = JSON.parse(reply.stdout);
  } catch {
    return fail(reply.status === 0 ? "its output was not JSON" : replyLine(reply));
  }
  if (parsed?.ok === false) {
    const problem = String(parsed.refusal?.message ?? parsed.error ?? "ok: false");
    return fail(problem, parsed.refusal?.code ?? problem);
  }
  return reply.status === 0 ? parsed : fail(replyLine(reply));
}

// The runs in a run listing's reply (`workflow status` or `workflow runs`). A
// reply with no list throws, so it is never read as no runs.
export function listedRuns(run, args) {
  const runs = archonJson(run, args)?.runs;
  if (!Array.isArray(runs)) {
    throw new Error(`archon ${args.slice(0, 2).join(" ")} failed: its reply had no list of runs`);
  }
  return runs;
}
