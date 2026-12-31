// The settle and act nodes of pbi-step: recording the step a stage ended,
// keeping what it left in the checkout, and carrying out the resolver's choice
// for a stop.
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { changedPaths, run } from "./checkout.mjs";
import { keepLeftovers } from "./kept.mjs";
import { runFailedStep, runLimitStop, waitReason } from "./limit.mjs";
import { endStep } from "./open-step.mjs";
import { historyOf, readJson, writeJson } from "./pbi-io.mjs";
import { markFollowed } from "./pbi-route.mjs";
import { settleMarks } from "./pending.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import { RESOLVED_FILE } from "./resolve.mjs";
import { settle } from "./route.mjs";
import { stepOf } from "./step.mjs";
import { resolverStop } from "./pbi-settle-actions.mjs";

export { actCommand } from "./pbi-settle-act.mjs";
// settle's record of a step, which act reads (settleCommand, actCommand).
const SETTLED_FILE = "settled.json";

// A queue never discards a stage's work. A stage that stopped with edits in
// the checkout has them kept as a commit on a pushed kept/ branch, apart from
// the issue's branch, which keeps its tip: the next run redoes the cut-off
// task from the start of its step plan, and the pull request shows only
// finished tasks (kept.mjs, #88). The checkout is then clean. Every commit of
// the issue's branch that only the checkout holds goes to GitHub too
// (publish.mjs publishBranch), so the work outlives the run and the next
// switch to the branch finds it level with GitHub. A red test of the
// test-first build stays off the branch, on a kept/ branch of its own.
// Returns `kept`, the commit that saved the leftovers and the branch that
// holds it on GitHub, or null, and `published`, what publishBranch did, or
// null when the checkout is not on the issue's branch.
function keepWork(repo, step, repository) {
  const dirty = changedPaths(repo).length > 0;
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith(`codex/${step.issue}-`)) {
    if (dirty) {
      throw new Error(
        `${step.owner} left uncommitted paths on ${branch || "a detached HEAD"}, not #${step.issue}'s branch`,
      );
    }
    return { kept: null, published: null };
  }
  // The leftovers go first: the kept commit sits on the stage's own commits,
  // so they reach GitHub with it even when the push of the branch fails.
  const kept = dirty ? keepLeftovers(repo, { issue: step.issue, owner: step.owner }) : null;
  const published = publishBranch(repo, { branch, issue: step.issue, repository });
  return { kept, published };
}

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
export function settleCommand({ step: stepFile, queue, history, repository, repo }) {
  const dir = dirname(history);
  rmSync(join(dir, RESOLVED_FILE), { force: true });
  rmSync(join(dir, SETTLED_FILE), { force: true });
  const joined = readJson(stepFile);
  const step = stepOf(joined, runFailedStep());
  const { kept, published } = keepWork(repo, step, repository);
  endStep(dir);
  const limit = runLimitStop();
  // `published` says in the run's log where the branch's local commits went.
  const pushed = published ? publishNote(published) : "";
  const print = (fields, code = 0) => {
    const out = JSON.stringify({ decision: "none", step, parked: false, published: pushed, ...fields });
    writeFileSync(join(dir, SETTLED_FILE), out);
    return { out, code };
  };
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
