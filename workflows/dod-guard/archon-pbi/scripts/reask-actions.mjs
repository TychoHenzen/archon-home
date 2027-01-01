import { dropAdvice } from "./advice.mjs";
import { retryNote } from "./parks.mjs";
import { releaseReviewPlan } from "./review-plan-retry.mjs";
import { releaseNote } from "./reask-plan.mjs";
import { oneLine } from "./route.mjs";

function unpark(deps, repository, number) {
  const released = deps.park({ action: "unpark", repository, issue: number });
  if (!released.ok) {
    throw new Error(released.problem ?? "the park is still on the issue");
  }
}

function retryHold(step, repository, deps) {
  unpark(deps, repository, step.number);
  try {
    deps.note(repository, step.number, retryNote(step.reason));
  } catch (error) {
    const said = oneLine(error.message);
    return { key: "retried", problem: `released, but the note saying so was not posted: ${said}` };
  }
  const stayed = dropAdvice(deps, repository, step.adviceIds ?? []);
  const kept = "released, but the comment with the hold's whole reason stayed";
  return { key: "retried", problem: stayed && `${kept}: ${stayed}` };
}

export function sweepOne(step, { repository, cwd }, deps) {
  const action = {
    keep: () => ({ key: "stuck" }),
    "retry-review": () => releaseReviewPlan(step, repository, deps),
    retry: () => retryHold(step, repository, deps),
    wait: () => releaseWait(step, repository, deps),
    release: () => releaseQuietHold(step, repository, deps),
  }[step.act];
  return action
    ? action()
    : restoreQuestion({ step, repository, cwd, deps });
}

function releaseWait(step, repository, deps) {
  if (step.open ?? deps.isOpen(repository, step.on)) return { key: "waiting" };
  unpark(deps, repository, step.number);
  return { key: "unparked" };
}

function releaseQuietHold(step, repository, deps) {
  unpark(deps, repository, step.number);
  try {
    deps.note(repository, step.number, releaseNote(step.held));
    return { key: "released" };
  } catch (error) {
    return {
      key: "released",
      problem: `released, but the note saying why was not posted: ${oneLine(error.message)}`,
    };
  }
}

function restoreQuestion({ step, repository, cwd, deps }) {
  const answer = deps.answer(repository, step.number);
  if (!answer || Number(answer.id) < Number(step.parkId)) {
    deps.put({ repository, issue: step.number, question: step.question, cwd });
    return { key: "asked" };
  }
  unpark(deps, repository, step.number);
  return { key: "unparked" };
}
