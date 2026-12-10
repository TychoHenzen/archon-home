// The Project snapshot a queue reads before it decides, as dod-guard's
// closure script takes it, and what its GitHub requests cost.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { countRequests } from "../../archon-shared/scripts/gh-tally.mjs";
import { readEpics } from "./epic.mjs";

const CLOSURE = dodGuardPath("skills", "complete-pr", "scripts", "closure.mjs");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// The closure's report, which goes to the run's log, not the node's output.
const closure = (args) =>
  execFileSync(process.execPath, [CLOSURE, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
const logged = (args) => process.stderr.write(closure(args));

// What a closure snapshot's GitHub requests cost, from its report's
// `requests`: GitHub charges the conditional reads it answered in full and
// the GraphQL reads passed through, and not a 304 Not Modified. A report
// that does not say counts nothing.
export function snapshotCost(report) {
  try {
    const { requests = {} } = JSON.parse(report);
    const { charged = 0, notModified = 0, passedThrough = 0 } = requests;
    return { charged: charged + passedThrough, free: notModified };
  } catch {
    return { charged: 0, free: 0 };
  }
}

// Takes a snapshot and counts its cost (gh-tally.mjs). One that fails
// reports no cost, though it may have read for minutes, so the tally marks
// it uncounted and the daily review says the reads are short. `run` is the
// tests'.
export function countedSnapshot(args, run = closure) {
  let report = "";
  try {
    report = run(args);
  } catch (error) {
    countRequests({ uncounted: 1 });
    throw error;
  }
  process.stderr.write(report);
  countRequests(snapshotCost(report));
}

const pendingClosures = (taken) => {
  const plan = JSON.parse(closure(["plan", `--snapshot=${taken}`]));
  return plan.closes.length + plan.statusRepairs.length;
};

// Throws BudgetShort when GitHub's API budget is too low (gh-budget.mjs).
export const snapshot = (options) => withinBudget(() => takeSnapshot(options));

export const takeSnapshot = (options) => fullSnapshot(options).read;

// The snapshot as takeSnapshot reads it, and `pending`, the closes and Status
// repairs its closure plan still holds when `plan` is set: a snapshot pick
// saves for the merge queue must say whether it has closes to apply.
export function fullSnapshot(options) {
  const taken = join(options.dir, "snapshot.json");
  const pending = closedSnapshot(options, taken);
  const read = annotatedSnapshot(taken, options);
  const planned = options.plan && pending === null;
  return { read, pending: planned ? pendingClosures(taken) : pending };
}

// The merge queue alone applies the closure plan: it closes delivered issues
// and sets them Done, even ones merged by hand, so only one queue ever writes
// it. Others leave it alone, as does a run told not to write (`apply`
// false). Returns 0 when the plan held nothing to apply, else null.
function closedSnapshot({ queue, repository, apply = true }, taken) {
  const args = ["snapshot", `--repository=${repository}`, `--output=${taken}`];
  countedSnapshot(args);
  const pending = queue === "merge" && apply ? pendingClosures(taken) : null;
  if (!pending) {
    return pending;
  }
  logged(["apply", `--snapshot=${taken}`]);
  countedSnapshot(args);
  return null;
}

// The open epics go into the saved snapshot, so every later reader of it
// (others.mjs, the ledger, the route step) classifies them the same way.
function annotatedSnapshot(taken, { dir, repository }) {
  const annotated = join(dir, "annotated.json");
  logged(["annotate", `--snapshot=${taken}`, `--output=${annotated}`]);
  const read = { ...readJson(annotated), epics: readEpics(repository) };
  writeFileSync(annotated, `${JSON.stringify(read, null, 2)}\n`);
  return read;
}
