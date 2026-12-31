// Parked or follow-up roots wait on explicit reasons, not queue ownership.
import { awaitedOf, holdOf } from "./parks.mjs";
import { referenceOf } from "./result-follow-up.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { heldWithoutPark } from "./ledger-holds.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

function askingRun(live, issue) {
  return live.find((run) => run.workflow_name === "pbi-ask" && String(run.inputs?.issue) === String(issue));
}

// What a root that carries a park waits for. `parks` are its park comments and
// `asked` the live pbi-ask run that holds its question, if any. A root may be
// asked about with no park left, when the owner deleted the comment by hand
// while the question still waits in Archon.
function parkedState(parks, asked) {
  if (asked) {
    const detail = parks[0]?.blocked ?? "a question to you waits in Archon";
    return { state: "asking", queue: null, run: asked.id, detail };
  }
  // A quiet hold asks no one on purpose: reask releases it once, and a
  // root held again stays held until someone deletes the comment.
  const hold = holdOf(parks.at(-1).blocked);
  if (hold) {
    return hold.stuck
      ? {
          state: "stuck",
          queue: null,
          detail: `stopped again after its retry, so the workflow stopped trying: ${hold.reason}`,
        }
      : { state: "queued", queue: null, detail: `held; the build queue's next run tries it again: ${hold.reason}` };
  }
  // A wait asks no one on purpose: the build queue's reask lifts it once
  // the issue it names closes.
  const wait = awaitedOf(parks.at(-1).blocked);
  if (wait) {
    return {
      state: "queued",
      queue: null,
      detail: `waits for ${wait.on} to close, then goes back to its queue: ${wait.reason}`,
    };
  }
  return { state: "stuck", queue: null, detail: `parked, and nothing is asking you: ${parks[0].blocked}` };
}

// A follow-up changes no code, so none of the issue queues takes it; the
// follow-up queue runs its command each day once the issue it follows has
// closed. When that queue asks the owner, it parks the follow-up on the
// question and checks it no more, so a follow-up with a park, or one that a
// pbi-ask run asks about, reads like any other root parked on a question.
export function followUpState(group, { live, issues }) {
  const issue = group.rootIssueNumber;
  const parks = parkedRecords(issues.get(issue)?.comments ?? []);
  const asked = askingRun(live, issue);
  if (parks.length > 0 || asked) {
    return parkedState(parks, asked);
  }
  const follows = referenceOf(group.followUp.follows);
  const detail = `a follow-up of ${follows}: pbi-follow-up-queue checks its result once ${follows} has closed`;
  return { state: "queued", queue: null, detail };
}

export function heldState(group, context) {
  const issue = group.rootIssueNumber;
  const parks = parkedRecords(context.issues.get(issue)?.comments ?? []);
  return parks.length === 0 ? heldWithoutPark(group, context) : parkedState(parks, askingRun(context.live, issue));
}
