// The stages of the three queues: which owners each queue runs, what a park
// comment calls each one, and what a queue says about an owner it cannot run.

import { park } from "./route-text.mjs";

export const QUEUES = ["refine", "build", "merge"];

// Whether `build` (spec.mjs buildOf) is one of the two spec builds, test
// first or plain. Both start from the root's own branch, need no assess
// before they run, and end at a draft pull request on dod-guard's ordinary
// path.
export const specBuild = (build) => build === "tdd" || build === "plain";

// The owners each queue runs on the root it holds. assess picks among the
// In Progress owners; one outside this list contradicts the facts that put
// the root in this queue. The build queue reaches refine only through a
// missing step plan (todoRoot).
const OWNERS = {
  refine: ["refine"],
  // The build queue stops at the draft pull request. A spec root's build
  // (tdd.mjs) opens it itself, inside its next-ticket step.
  build: ["refine", "next-ticket", "submit-draft-pr"],
  // A pull request gets one review (fit refuses a second), then its fix, then the merge.
  merge: ["next-ticket", "conflict-triage", "submit-draft-pr", "review-pr", "fix-pr-review", "repair-check", "complete-pr"],
};

// What a reader of a park comment calls each stage. The owner ids are the
// workflow's names and mean nothing on an issue.
const STAGE_NAMES = {
  refine: "refinement",
  "next-ticket": "implementation",
  "submit-draft-pr": "draft pull request",
  "review-pr": "code review",
  "fix-pr-review": "review fix",
  "complete-pr": "merge",
  "conflict-triage": "merge conflict",
  "repair-check": "failed-check repair",
  assess: "next-step choice",
  // A step whose route parked the root, and one whose next-step choice fit
  // turned into a stop, ran no stage of their own.
  park: "routing check",
  blocked: "next-step choice",
};

export function stageName(owner) {
  return `the ${STAGE_NAMES[owner] ?? owner} stage`;
}

// The same name opening a sentence.
export function openingStageName(owner) {
  const name = stageName(owner);
  return name[0].toUpperCase() + name.slice(1);
}

export function ownersOf(queue) {
  const owners = OWNERS[queue];
  if (!owners) {
    throw new Error(`unknown queue ${queue}; expected one of ${QUEUES.join(", ")}`);
  }
  return owners;
}

// What the queue says when assess picks an owner outside its list: the facts
// that put the root here and assess's reading disagree, and the resolver
// reads both and picks the stage.
export function misfit(queue, issue, { owner, reason }) {
  return {
    blocked:
      `GitHub's state puts #${issue} in the ${queue} queue, but the stage that chooses the next step ` +
      `picked ${stageName(owner)}, which the ${queue} queue never runs. Its reason: ${reason}`,
    unblocks_when:
      "Someone checks the pull request, its review and its open review threads, and settles which reading is right.",
  };
}

// What the queue says when assess picks implementation for a spec root that
// already has its pull request: the spec build ended at that pull request, and
// it has no handoff by design, so "no pushed handoff" is no reason to rebuild.
export function builtSpec(issue, pullRequest) {
  return {
    blocked:
      `#${issue} is a spec built from its branch, and its pull request #${pullRequest} is open, so implementation does not ` +
      "run again. A spec issue is on the ordinary path and never has an implementation handoff.",
    unblocks_when: "The code review, its fix, a failed-check repair or the merge stage takes the pull request on.",
  };
}

// What the queue says when assess picks a second review. The resolver sends
// the root to the review fix or the merge stage instead.
export function secondReview(issue, pullRequest) {
  return {
    blocked:
      `#${issue}'s pull request #${pullRequest} already has its one review-pr review, so the workflow runs no ` +
      "second one. A head that moved after it needs fresh checks, never a fresh review.",
    unblocks_when: "The review fix stage handles the open review threads, or the merge stage runs once none is open.",
  };
}
