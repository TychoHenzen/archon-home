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
import { adviceOn, deleteComment, dropAdvice } from "./advice.mjs";
import { UNASKED, WAITING, awaitedOf, holdOf, retryNote } from "./parks.mjs";
import { issueComments, issueOpen, postComment, readAnswer } from "./answers.mjs";
import { putQuestion } from "./ask.mjs";
import { reviewReentryBlock, reviewPlanReentry, releaseReviewPlan } from "./review-plan-retry.mjs";
import { oneLine } from "./route.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

// What the sweep does with a park, read from who wrote it. askOwner's parks
// carry the question after WAITING, or as the whole first line when it went
// on the issue; holdUntil's name the issue they wait for; holdIssue's say
// whether the one retry is spent. Any other park is released, and `held`
// keeps what it said for the note on the issue.
export function planOfPark({ blocked, unblocksWhen }) {
  const hold = holdOf(blocked);
  if (hold) {
    return hold.stuck ? { act: "keep" } : { act: "retry", reason: hold.reason };
  }
  if (blocked.startsWith(WAITING)) {
    return { act: "ask", question: blocked.slice(WAITING.length) };
  }
  if (unblocksWhen === UNASKED) {
    return { act: "ask", question: blocked };
  }
  const wait = awaitedOf(blocked);
  return wait ? { act: "wait", on: wait.on } : { act: "release", held: { blocked, unblocksWhen } };
}

// Each open, parked root that no live pbi-ask run asks about, with its newest
// park's comment id and what to do with it. `groups` are classify's, `issues`
// the snapshot's, and `asking` the issue numbers a live pbi-ask run asks
// about. A root whose question waits in Archon is left alone whoever wrote
// its park: the owner's answer releases it.
export function reaskPlan({ groups, issues, asking, reviewBlocked = () => false }) {
  const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
  const plan = [];
  for (const { rootIssueNumber: number } of groups) {
    const issue = byNumber.get(number);
    const park = parkedRecords(issue?.comments).at(-1);
    if (issue?.state === "open" && park && !asking.has(number)) {
      const step = { number, parkId: park.commentId, ...planOfPark(park) };
      const reentry = reviewPlanReentry(park, issue.comments);
      if (reentry && reviewBlocked(number)) continue;
      plan.push(withAdvice(reentry ? { ...step, ...reentry } : step, issue.comments));
    }
  }
  return plan;
}

// A retry quotes the reason in the newest advice comment after its park,
// and removes every advice comment, an earlier hold's too, as `adviceIds`.
function withAdvice(step, comments) {
  const advice = ["retry", "retry-review"].includes(step.act) ? adviceOn(comments) : [];
  if (advice.length === 0) {
    return step;
  }
  const own = advice.filter(({ id }) => Number(id) > Number(step.parkId));
  const reason = own.at(-1)?.reason ?? step.reason;
  return { ...step, reason, adviceIds: advice.map(({ id }) => id) };
}

// The comment a released issue gets, so its history still says why it was
// held once the park comment is gone.
export function releaseNote({ blocked, unblocksWhen }) {
  return [
    "## Released from hold",
    "The build queue released this issue. Its hold asked no question the workflow wrote for the owner, " +
      "so the issue goes back to its queue. If it stops again, the workflow decides how to go on, " +
      "and asks the owner only what the owner alone can answer.",
    `The hold said: ${oneLine(blocked, "not stated")}`,
    `It was to come off when: ${oneLine(unblocksWhen, "not stated")}`,
  ].join("\n\n") + "\n";
}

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

function unpark(deps, repository, number) {
  const released = deps.park({ action: "unpark", repository, issue: number });
  if (!released.ok) {
    throw new Error(released.problem ?? "the park is still on the issue");
  }
}

// Releases a first quiet hold with a note that quotes its whole reason, then
// removes the advice comments, whose reason the note now carries.
function retryHold(step, repository, deps) {
  unpark(deps, repository, step.number);
  try {
    deps.note(repository, step.number, retryNote(step.reason));
  } catch (error) {
    // ASSUMPTION: without the note the next hold reads as a first one, so
    // the root gets one more retry, never a question. The advice stays, so
    // the next run still reads all of the reason.
    const said = oneLine(error.message);
    const problem = `released, but the note saying so was not posted: ${said}`;
    return { key: "retried", problem };
  }
  const stayed = dropAdvice(deps, repository, step.adviceIds ?? []);
  const kept = "released, but the comment with the hold's whole reason stayed";
  return { key: "retried", problem: stayed && `${kept}: ${stayed}` };
}

// One planned park, done. Returns the report key it goes under, and a
// problem that did not stop it.
function sweepOne(step, { repository, cwd }, deps) {
  const { number } = step;
  if (step.act === "keep") {
    return { key: "stuck" };
  }
  if (step.act === "retry-review") {
    return releaseReviewPlan(step, repository, deps);
  }
  if (step.act === "retry") {
    return retryHold(step, repository, deps);
  }
  if (step.act === "wait") {
    if (step.open ?? deps.isOpen(repository, step.on)) {
      return { key: "waiting" };
    }
    unpark(deps, repository, number);
    return { key: "unparked" };
  }
  if (step.act === "release") {
    unpark(deps, repository, number);
    try {
      deps.note(repository, number, releaseNote(step.held));
      return { key: "released" };
    } catch (error) {
      return { key: "released", problem: `released, but the note saying why was not posted: ${oneLine(error.message)}` };
    }
  }
  const answer = deps.answer(repository, number);
  if (!answer || Number(answer.id) < Number(step.parkId)) {
    deps.put({ repository, issue: number, question: step.question, cwd });
    return { key: "asked" };
  }
  unpark(deps, repository, number);
  return { key: "unparked" };
}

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
  const report = { asked: [], unparked: [], released: [], retried: [], stuck: [], waiting: [], problems: [], later: [] };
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
