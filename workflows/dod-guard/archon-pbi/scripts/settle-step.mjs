// The settle and act nodes of pbi-step: recording the step a stage ended,
// keeping what it left in the checkout, and carrying out the resolver's choice
// for a stop.
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runFailedStep, runLimitStop, waitReason } from "./limit.mjs";
import { endStep } from "./open-step.mjs";
import { historyOf, readJson, writeJson } from "./pbi-io.mjs";
import { markFollowed } from "./pbi-route.mjs";
import { resolverStop } from "./pbi-settle-actions.mjs";
import { settleMarks } from "./pending.mjs";
import { keepWork, qualityStopped, settlementNote, SETTLED_FILE } from "./settle-work.mjs";
import { RESOLVED_FILE } from "./resolve.mjs";
import { settle } from "./route.mjs";
import { stepOf } from "./step.mjs";



// A step a provider limit cut off did not finish, so it stays out of the
// history, and Archon runs it again at the reset. Its leftovers are still
// kept, so the resumed stages start from a clean checkout, and its commits
// are on GitHub before Archon runs it again, as after any other stop.
//
// `decision` tells the next nodes what to do: "none" moves on, and "resolve"
// hands the stop to the resolve node, which sends it back, holds it, or asks
// the owner only for a permission, a secret or a forbidden action.
//
// The joined step comes from the file `--step` names, and the settled record
// also goes to SETTLED_FILE beside the history, where act reads it. Both
// outgrow a Windows command line (32,767 characters) once a stage stops with
// a long report.
//
// Once the stage's leftovers are kept the checkout holds nothing of the step,
// so its record goes, and a resumed run finds no unfinished step (open-step.mjs).
export function settleCommand({ step: stepFile, queue, history, repository, repo }, deps = {}) {
  const dir = dirname(history);
  rmSync(join(dir, RESOLVED_FILE), { force: true });
  rmSync(join(dir, SETTLED_FILE), { force: true });
  const joined = readJson(stepFile);
  const original = stepOf(joined, runFailedStep());
  const work = keepWork(repo, { step: original, repository, plain: joined.pick.build === "plain" }, deps);
  const { kept, failure } = work;
  const step = qualityStopped(original, failure);
  endStep(dir);
  const limit = runLimitStop();
  // `published` says in the run's log where the branch's local commits went.
  const pushed = settlementNote(work);
  const print = settledPrinter(dir, step, pushed);
  if (limit) {
    const leftovers = kept ? `; its leftovers are kept as ${kept.sha} on ${kept.branch}` : "";
    return print({ waiting: `${waitReason(limit)}${leftovers}` });
  }
  const past = historyOf(history);
  const decision = settle(step, past, kept);
  writeJson(history, [...past, step]);
  markFollowed(dir, joined.pick?.rerouted);
  const used = settleMarks({ repository, pick: joined.pick, step });
  if (!decision.park) {
    return print({ problem: used });
  }
  return print(resolverStop({ decision, step, queue, dir, used, joined, repo }));
}

function settledPrinter(dir, step, pushed) {
  return (fields, code = 0) => {
    const out = JSON.stringify({ decision: "none", step, parked: false, published: pushed, ...fields });
    writeFileSync(join(dir, SETTLED_FILE), out);
    return { out, code };
  };
}
