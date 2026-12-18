// The step a run has begun on a pull request's branch and not yet settled
// (#206). pbi-step's checkout node records it once the switch is done, and
// settle removes the record after it kept what the stage left. When Archon
// resumes a run whose process died, the loop starts the step over from its
// route, and the next checkout finds the record of the step that never
// settled. What the checkout holds is then that step's own: only a step of
// the run writes in the run's worktree, and every step before it settled and
// left the checkout clean. The edits go to a kept/ branch as a stopped
// stage's do (kept.mjs), and the step starts again from GitHub's copy of the
// branch. write-off #149 failed at this switch on 2026-12-17, with a staged
// merge of the base that its conflict triage had left, and was held.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { changedPaths } from "./checkout.mjs";
import { keepLeftovers } from "./kept.mjs";
import { readJson, writeJson } from "./pbi-io.mjs";

const OPEN_STEP_FILE = "open-step.json";

export function beginStep(dir, { issue, owner, branch }) {
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, OPEN_STEP_FILE), { issue, owner, branch });
}

export function endStep(dir) {
  rmSync(join(dir, OPEN_STEP_FILE), { force: true });
}

// The record of a step on `issue` that never settled, or null. ASSUMPTION: a
// record that cannot be read, which a death in the middle of its write leaves,
// counts as none, so the checkout is refused and the files stay where they are.
function unsettled(dir, issue) {
  const file = join(dir, OPEN_STEP_FILE);
  try {
    const step = existsSync(file) ? readJson(file) : null;
    return step?.issue === issue ? step : null;
  } catch {
    return null;
  }
}

// Saves what an unsettled step of this run left in the checkout on a pushed
// kept/ branch and puts the checkout back at its commit. Returns `{ owner,
// files, sha, branch }`, or null when no step of this run left anything: a
// checkout dirtied by anything else is never touched. A save that fails
// throws, with every file still in the checkout (kept.mjs).
export function keepUnsettled(repo, { dir, issue }) {
  const step = unsettled(dir, issue);
  const files = step ? changedPaths(repo).length : 0;
  if (files === 0) {
    return null;
  }
  const { sha, branch } = keepLeftovers(repo, { issue, owner: step.owner });
  return { owner: step.owner, files, sha, branch };
}

export function unsettledNote({ owner, files, sha, branch }) {
  const held = `${files} changed file${files === 1 ? "" : "s"}`;
  const left = `The ${owner} step of this run stopped before it finished and left ${held} in the checkout.`;
  const saved = `They are saved as commit ${sha} on ${branch}, and the step starts again from GitHub's copy.`;
  return `${left} ${saved}`;
}

// The save is already on GitHub and a retry finds a clean checkout, so the
// message of a switch that fails after the save is the only place left that
// names the kept/ branch.
export function withSaveNote(error, interrupted) {
  if (!interrupted) {
    return error;
  }
  return new Error(`${error.message} ${unsettledNote(interrupted)}`, { cause: error });
}
