import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { adviceOn } from "./advice.mjs";
import { UNASKED, WAITING, awaitedOf, holdOf } from "./parks.mjs";
import { reviewPlanReentry } from "./review-plan-retry.mjs";
import { oneLine } from "./route.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

export function planOfPark({ blocked, unblocksWhen }) {
  return planOfHold(blocked) ?? planOfQuestion(blocked, unblocksWhen) ?? planOfWait(blocked, unblocksWhen);
}

function planOfHold(blocked) {
  const hold = holdOf(blocked);
  if (!hold) return null;
  return hold.stuck ? { act: "keep" } : { act: "retry", reason: hold.reason };
}

function planOfQuestion(blocked, unblocksWhen) {
  if (blocked.startsWith(WAITING)) return { act: "ask", question: blocked.slice(WAITING.length) };
  return unblocksWhen === UNASKED ? { act: "ask", question: blocked } : null;
}

function planOfWait(blocked, unblocksWhen) {
  const wait = awaitedOf(blocked);
  return wait ? { act: "wait", on: wait.on } : { act: "release", held: { blocked, unblocksWhen } };
}

export function reaskPlan({ groups, issues, asking, reviewBlocked = () => false }) {
  const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
  const plan = [];
  for (const { rootIssueNumber: number } of groups) {
    const step = planIssue({ number, issue: byNumber.get(number), asking, reviewBlocked });
    if (step) plan.push(step);
  }
  return plan;
}

function planIssue({ number, issue, asking, reviewBlocked }) {
  const park = parkedRecords(issue?.comments).at(-1);
  if (!isEligiblePark({ issue, park, asking, number })) return null;
  const step = { number, parkId: park.commentId, ...planOfPark(park) };
  const reentry = reviewPlanReentry(park, issue.comments);
  if (reentry && reviewBlocked(number)) return null;
  return withAdvice(reentry ? { ...step, ...reentry } : step, issue.comments);
}

function isEligiblePark({ issue, park, asking, number }) {
  return issue?.state === "open" && Boolean(park) && !asking.has(number);
}

function withAdvice(step, comments) {
  const advice = ["retry", "retry-review"].includes(step.act) ? adviceOn(comments) : [];
  if (advice.length === 0) return step;
  const own = advice.filter(({ id }) => Number(id) > Number(step.parkId));
  const reason = own.at(-1)?.reason ?? step.reason;
  return { ...step, reason, adviceIds: advice.map(({ id }) => id) };
}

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
