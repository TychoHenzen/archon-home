import { adviceBody, adviceOn, dropAdvice } from "./advice.mjs";
import {
  countsAsRetry,
  heldPark,
  holdKind,
  stuckPark,
} from "./parks.mjs";
import { REENTRY_DELAY, reviewPlanHold, reviewPlanReceipts } from "./review-plan-retry.mjs";
import { oneLine } from "./route.mjs";

export function commentsOr(deps, repository, issue) {
  try {
    return deps.comments(repository, issue);
  } catch {
    return [];
  }
}

export const ownPark = (held, park) =>
  held.ok &&
  held.parked?.length === 1 &&
  held.parked[0].blocked === park.blocked;

export function postAdvice(deps, { repository, issue }, whole) {
  try {
    deps.note(repository, issue, adviceBody(whole));
    return "";
  } catch (error) {
    const said = oneLine(error.message);
    return `the whole reason was not posted beside the hold: ${said}`;
  }
}

export function renewAdvice(deps, target, { comments, whole }) {
  const stale = adviceOn(comments).map(({ id }) => id);
  const stayed = dropAdvice(deps, target.repository, stale);
  return [
    stayed && `an earlier hold's whole reason stayed: ${stayed}`,
    whole && postAdvice(deps, target, whole),
  ]
    .filter(Boolean)
    .join("; ");
}

export function spendRetries(deps, repository, comments) {
  const failed = [];
  for (const { id } of comments.filter(({ body }) => countsAsRetry(body))) {
    try {
      deps.spend(repository, id);
    } catch (error) {
      failed.push(oneLine(error.message));
    }
  }
  return failed.length > 0 ? `a retry note still counts against it: ${failed.join("; ")}` : "";
}

export function reviewPark({ reason, comments, now, target }) {
  return reviewPlanReceipts(comments).length
    ? stuckPark(reason)
    : reviewPlanHold(reason, now() + REENTRY_DELAY, target);
}

export function ordinaryPark(reason, comments) {
  const kind = holdKind(reason, comments);
  return { park: kind.stuck ? stuckPark(reason, kind) : heldPark(reason), stuck: kind.stuck };
}
