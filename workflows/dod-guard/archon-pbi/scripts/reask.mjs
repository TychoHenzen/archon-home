// The build queue's sweep for parked issues whose question reaches nobody.
// A park holds an issue until the owner answers, but the owner only hears of
// it while a pbi-ask run waits in Archon's attention queue. That run can be
// missing: Archon cancelled questions seconds after they started on
// 2026-11-24 and 25 while the parks went on saying the workflow waits, and a
// session can park an issue itself with no question asked at all. Every
// build run puts each such question in Archon again.
//
// A park whose answer is already on the issue comes off instead. pbi-ask
// posts the answer before it unparks, so an unpark that failed there would
// otherwise hold an answered issue, and asking again would ask it twice.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { UNASKED, WAITING, ownerQuestion, putQuestion, readAnswer } from "./ask.mjs";
import { oneLine } from "./route.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

// The question a park stands for. askOwner's parks carry it after WAITING,
// or as the whole first line when the question went on the issue; any other
// park says what stopped and what would release the issue.
export function questionOfPark({ blocked, unblocksWhen }) {
  if (blocked.startsWith(WAITING)) {
    return blocked.slice(WAITING.length);
  }
  if (unblocksWhen === UNASKED) {
    return blocked;
  }
  return ownerQuestion({ blocked, unblocks_when: unblocksWhen });
}

// Each open, parked root that no live pbi-ask run asks about, with its newest
// park's comment id and question. `groups` are classify's, `issues` the
// snapshot's, and `asking` the issue numbers a live pbi-ask run asks about.
export function reaskPlan({ groups, issues, asking }) {
  const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
  const plan = [];
  for (const { rootIssueNumber: number } of groups) {
    const issue = byNumber.get(number);
    const park = parkedRecords(issue?.comments).at(-1);
    if (issue?.state === "open" && park && !asking.has(number)) {
      plan.push({ number, parkId: park.commentId, question: questionOfPark(park) });
    }
  }
  return plan;
}

const DEPS = { answer: readAnswer, put: putQuestion, park: parkIssue, now: Date.now };

// ASSUMPTION: the reask node runs under a timeout of 10 minutes, and
// putQuestion takes up to about a minute per question. Counted from the
// node's start, the snapshot included, starting no ask after 8 minutes keeps
// the sweep inside it; the rest wait for the next run.
export const BUDGET_MS = 8 * 60_000;

// Asks each planned issue's question again, or unparks it when the owner's
// answer came after its park. The snapshot keeps no comment authors, so the
// answer is read as the build step reads it, by the login gh writes as.
// An issue that fails is a problem in the report and the sweep goes on: the
// next build run tries it again, as it does the issues under `later`, which
// the time budget left: no ask starts at or after `deadline`. The report
// names issues by number under keys of its own; daily-review reads a
// top-level `issue`, `state` or `reason` as a queue's pick.
export function sweep({ plan, repository, cwd, deadline }, deps = DEPS) {
  const report = { asked: [], unparked: [], problems: [], later: [] };
  for (const { number, parkId, question } of plan) {
    if (deps.now() >= deadline) {
      report.later.push(number);
      continue;
    }
    try {
      const answer = deps.answer(repository, number);
      if (!answer || Number(answer.id) < Number(parkId)) {
        deps.put({ repository, issue: number, question, cwd });
        report.asked.push(number);
        continue;
      }
      const released = deps.park({ action: "unpark", repository, issue: number });
      if (!released.ok) {
        throw new Error(released.problem ?? "the park is still on the issue");
      }
      report.unparked.push(number);
    } catch (error) {
      report.problems.push(`#${number}: ${oneLine(error.message)}`);
    }
  }
  return report;
}
