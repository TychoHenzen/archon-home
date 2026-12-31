// The build queue's sweep of parked issues that no live question holds. A
// park holds an issue until the owner answers, but the owner only hears of it
// while a pbi-ask run waits in Archon's attention queue. That run can be
// missing: Archon cancelled questions seconds after they started on
// 2026-11-24 and 25 while the parks went on saying the workflow waits. Every
// build run puts each such question in Archon again.
//
// Only a question the workflow asked goes back to the owner. The resolver
// is the one writer of the owner's questions, so a park in any other words
// (one the workflow wrote before the resolver existed, or one a person or
// goal-sdlc wrote) is a stop no resolver read. It goes back to its queue
// instead, and if the issue stops again the resolver decides what happens.
// On 2026-11-25 such parks reached the owner as ten "questions" that were
// refinement notes, a run that ended after no steps, and a wait for another
// issue to merge. A park the resolver wrote to wait for another issue asks
// nothing, and comes off once that issue closes.
//
// A park whose answer is already on the issue comes off instead. pbi-ask
// posts the answer before it unparks, so an unpark that failed there would
// otherwise hold an answered issue, and asking again would ask it twice.
//
// A quiet hold (hold.mjs holdIssue) comes off once, with a note, so the next
// run tries the root again. A root held after that is stuck: the sweep
// leaves its hold alone and reports it, and still asks no one. The note
// quotes the hold's whole reason, from its advice comment (advice.mjs), and
// the first step that works on the root afterwards is handed that reason as
// its direction (retry.mjs).

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { deleteComment } from "./advice.mjs";
import { issueComments, issueOpen, postComment, readAnswer } from "./answers.mjs";
import { putQuestion } from "./ask.mjs";
import { reviewReentryBlock } from "./review-plan-reentry.mjs";
import { reaskPlan } from "./reask-plan.mjs";
import { emptySweepReport } from "./reask-report.mjs";
import { oneLine } from "./route.mjs";
import { sweepOne } from "./reask-actions.mjs";
export { planOfPark, reaskPlan, releaseNote } from "./reask-plan.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

// What the sweep does with a park, read from who wrote it. askOwner's parks
// carry the question after WAITING, or as the whole first line when it went
// on the issue; holdUntil's name the issue they wait for; holdIssue's say
// whether the one retry is spent. Any other park is released, and `held`
// keeps what it said for the note on the issue.
const DEPS = {
  answer: readAnswer,
  put: putQuestion,
  park: parkIssue,
  isOpen: issueOpen,
  note: postComment,
  drop: deleteComment,
  now: Date.now,
  comments: issueComments,
  reviewReentryBlock,
};

// ASSUMPTION: the reask node runs under a timeout of 10 minutes, and
// putQuestion takes up to about a minute per question. Counted from the
// node's start, the snapshot included, starting no ask after 8 minutes keeps
// the sweep inside it; the rest wait for the next run.
export const BUDGET_MS = 8 * 60_000;

// Does each planned park's act: asks a question again, or unparks it when the
// owner's answer came after its park; leaves a wait while its issue is open
// (its `open`, waited.mjs, else GitHub's answer)
// and unparks it once that closes; releases a first quiet hold with a note
// and leaves a stuck one; releases any other park with a note. The
// snapshot keeps no comment authors, so the answer is read as the build step
// reads it, by the login gh writes as. An issue that fails is a problem in
// the report and the sweep goes on: the next build run tries it again, as it
// does the issues under `later`, which the time budget left: nothing starts
// at or after `deadline`. The report names issues by number under keys of
// its own; daily-review reads a top-level `issue`, `state` or `reason` as a
// queue's pick.
export function sweep({ plan, repository, cwd, deadline, reviewBlocked = () => true }, deps = DEPS) {
  const report = emptySweepReport();
  for (const step of plan) {
    if (deps.now() >= deadline) {
      report.later.push(step.number);
      continue;
    }
    try {
      const { key, problem } = sweepOne(step, { repository, cwd }, { ...deps, reviewBlocked });
      report[key].push(step.number);
      if (problem) {
        report.problems.push(`#${step.number}: ${problem}`);
      }
    } catch (error) {
      report.problems.push(`#${step.number}: ${oneLine(error.message)}`);
    }
  }
  return report;
}
