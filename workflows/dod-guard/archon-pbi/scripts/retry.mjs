// What the resolver said the next run should try on a root the workflow held
// quietly and then released. reask.mjs posts a "Trying again" note that
// quotes the hold's whole reason (parks.mjs retryNote). The first step that
// works on the root after that, whichever stage it runs, gets the reason as
// its direction, after any answer from the owner, because the owner's word
// outranks the workflow's. Settle marks the note used once that step is
// recorded, so no later step follows it again (pending.mjs).
//
// The reason was written when the issue was held, so the direction says so
// and tells the step to check it against GitHub first, as the follow-up's
// does (follow-up.mjs). As a plain order it would override what the step
// reads there, even once it is out of date.

import { BECAUSE, CLOSING_MARKS, RETRY_STATE, retryState } from "./parks.mjs";
import { oneLine } from "./route.mjs";

export const usedRetry = (body) => body.replace(RETRY_STATE, retryState("used"));

// The direction a step gets: when the reason was written, what to do with
// it, and then the reason itself.
export function retryDirection(issue, reason) {
  return (
    `The workflow held #${issue} when a stage stopped, wrote this reason, ` +
    "and then released the hold to try again. The reason says what the " +
    "next run should try. It was written when the issue was held, so parts " +
    "of it may be out of date. Check each part against GitHub first, and " +
    `drop any part that no longer applies. The hold's reason: ${reason}`
  );
}

// The newest retry note `login` posted on issue `issue`, as the direction a
// step reads, while no step has used it. A newer note replaces an older one,
// used or not. A note from before the state marker existed has none, so no
// step reads it. `comments` is the issue's comment list, oldest first.
export function pendingRetry(comments, login, issue) {
  const last = comments
    .filter((comment) => comment.login === login && RETRY_STATE.test(comment.body))
    .at(-1);
  const body = last?.body ?? "";
  const state = RETRY_STATE.exec(body)?.[1];
  const from = body.indexOf(BECAUSE);
  // A note after a timeout closes with TIMED_OUT in place of RETRIED.
  const ends = CLOSING_MARKS.map((mark) => body.indexOf(mark, from)).filter((at) => at !== -1);
  if (state !== "pending" || from === -1 || ends.length === 0) {
    return null;
  }
  const reason = oneLine(body.slice(from + BECAUSE.length, Math.min(...ends)));
  return reason ? { id: last.id, reason, note: retryDirection(issue, reason) } : null;
}
