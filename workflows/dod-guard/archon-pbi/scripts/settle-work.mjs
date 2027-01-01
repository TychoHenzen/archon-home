// Keep a stopped stage's commits, or retain an exact rejected local candidate
// for bounded plain implementation repair. No quality refusal is a push.
import { changedPaths, run } from "./checkout.mjs";
import { keepLeftovers } from "./kept.mjs";
import { localQualityRepair, qualityRepairNote } from "./pack-quality-failure.mjs";
import { publishBranch, publishNote } from "./publish.mjs";

export const SETTLED_FILE = "settled.json";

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
export function keepWork(repo, { step, repository, plain }, deps = {}) {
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
  return publishOrRetain({ repo, step, repository, branch, plain, dirty, kept }, deps);
}

const plainRepair = ({ plain, dirty, step }) => plain && !dirty && step.owner === "next-ticket";

function publishOrRetain({ repo, step, repository, branch, plain, dirty, kept }, deps) {
  try {
    const published = (deps.publish ?? publishBranch)(repo, { branch, issue: step.issue, repository });
    return { kept, published };
  } catch (failure) {
    const repair = deps.repair ?? localQualityRepair;
    if (!plainRepair({ plain, dirty, step })) throw failure;
    if (!repair(repo, { branch, issue: step.issue, repository, failure })) {
      throw failure;
    }
    return { kept, published: null, failure };
  }
}

export function qualityStopped(step, failure) {
  if (!failure) return step;
  const note = qualityRepairNote(failure);
  const original = step.blocked ? `${step.blocked}\n\n` : "";
  return {
    ...step, outcome: "blocked",
    blocked: `${original}${note}\n${failure.message}`,
    unblocks_when: `${note} ${step.unblocks_when}`,
  };
}

export function settlementNote({ published, failure }) {
  if (published) return publishNote(published);
  return failure ? qualityRepairNote(failure) : "";
}
