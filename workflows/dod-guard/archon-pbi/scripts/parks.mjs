// The comments that park an issue, and how to read one back: the issue a park
// waits for, the question it asks, and the hold the workflow leaves when a
// stop cannot be moved. ask.mjs puts them on an issue, and reask.mjs reads
// them to decide what the next run does.
import { oneLine } from "./route.mjs";

// A hold comment is read on a phone, so it quotes a stage's report only up
// to this many characters, cut at a word. The run's log keeps the whole of it.
export const HOLD_LIMIT = 300;
export function clipped(text, limit = HOLD_LIMIT) {
  if (text.length <= limit) {
    return text;
  }
  const cut = text.slice(0, limit);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : limit)} ... (the run's log has the rest)`;
}

// How a park that holds the issue until another one closes opens. No
// question goes with it: reask.mjs reads the issue back and releases the park
// once that issue is closed.
const AWAITED = /^The workflow waits for ((?:[\w.-]+\/[\w.-]+)?#\d+) to close: /u;

// The park for the resolver's wait. `on` is issueRef's form, `#N` or
// `owner/name#N`.
export function waitPark(on, reason) {
  return {
    blocked: `The workflow waits for ${on} to close: ${oneLine(reason, "the resolver gave no reason")}`,
    unblocks_when:
      `${on} closes. The build queue's next run then releases this issue, and its queue picks it up again. ` +
      "No question is asked. Deleting this comment by hand releases the issue sooner.",
  };
}

// The issue a wait park waits for and why, or null for any other park.
export function awaitedOf(blocked) {
  const match = AWAITED.exec(blocked);
  return match ? { on: match[1], reason: blocked.slice(match[0].length) } : null;
}

// The repository and number a waited-for issue reference names.
export function refTarget(ref, repository) {
  const match = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/u.exec(ref);
  if (!match) {
    throw new Error(`${ref} is not an issue reference`);
  }
  return { repository: match[1] ?? repository, number: Number(match[2]) };
}

// How a park that waits on Archon opens. reask.mjs reads the question back
// from it.
export const WAITING = "The workflow is waiting for your answer to this question: ";

// The park that holds the issue while its question waits in Archon.
export function waitingPark(question) {
  return {
    blocked: `${WAITING}${oneLine(question)}`,
    unblocks_when:
      "Someone answers the question in Archon (run `archon workflow attention`, or open the Archon web console). " +
      "The answer is posted on this issue, this comment is deleted for you, and the queue picks the issue up again. " +
      "Deleting this comment by hand releases the issue without an answer.",
  };
}

// How a park that asks on the issue itself ends. reask.mjs reads its
// question back as the park's first line.
export const UNASKED =
  "Someone answers the question in a comment on this issue, then deletes this comment, " +
  "and the queue picks the issue up again.";

// The park when Archon would not take the question: the issue itself asks it.
export function unaskedPark(question) {
  return { blocked: oneLine(question), unblocks_when: UNASKED };
}

// How the workflow's own holds open. A hold asks no one: the owner wants
// one review, one fix pass and a merge, and decided on 2026-11-27 that no
// stop the workflow itself cannot remove is worth a question. The build
// queue's reask releases a HELD park once, with a RETRIED note, so the next
// run tries the root again. A root held after that gets a STUCK park, which
// stays until someone deletes it.
export const HELD = "The workflow held this issue without asking anyone and tries it again on the next run: ";
export const STUCK = "The workflow stopped trying this issue after it stopped twice: ";
// The same last hold, for a root whose retries after timeouts ran out (TIMEOUT_RETRIES).
export const STUCK_TIMEOUT = "The workflow stopped trying this issue after its steps kept timing out: ";
export const RETRIED = "<!-- pbi-hold retried -->";

// Whether the reason in a retry note still waits for the first step that
// works on the issue. The note's closing mark (RETRIED, or TIMED_OUT below)
// stays whatever this says, since the next hold counts it to decide whether
// the issue is stuck. retry.mjs hands the reason on.
export const RETRY_STATE = /<!-- pbi-retry state=(pending|used) -->/u;
export const retryState = (state) => `<!-- pbi-retry state=${state} -->`;
export const BECAUSE = "It was held because:";

// A stop on a timeout says nothing about the issue, so its retry does not
// spend the one retry above (owner, 2026-12-13). Write-off #142 was left
// stuck on 2026-12-12 after a smoke check ran past 20 minutes and then a
// listing of Claude's plugins ran past its limit, and neither had to do
// with #142. Its retry note carries TIMED_OUT in place of RETRIED.
export const TIMED_OUT = "<!-- pbi-hold timed out -->";
// A STUCK park uses up the retries that led to it, so hold.mjs turns the
// closing mark of each retry note into this one, which no hold counts. The
// root someone then releases gets its retry back. Before 2026-12-28 a retry
// note counted for the life of the issue: write-off #94 and #98 were retried
// on 2026-12-25 and 2026-12-26, released by hand on 2026-12-28, and left
// stuck again that day at their first stop, one of them a provider crash.
// ASSUMPTION: the owner who deletes a STUCK park wants the root tried as a
// root is tried the first time, with one quiet retry, since the park's own
// words say its queue picks it up again.
export const SPENT = "<!-- pbi-hold spent -->";
// The marks that close a retry note, whichever kind of hold it released.
// retry.mjs ends the note's reason at the first one it finds.
export const CLOSING_MARKS = [RETRIED, TIMED_OUT, SPENT];
const COUNTED = [RETRIED, TIMED_OUT];

// Whether a comment is a retry note the next hold still counts.
export const countsAsRetry = (body) => COUNTED.some((mark) => String(body).includes(mark));

// The same note once a STUCK park has used it up.
export const spentNote = (body) => COUNTED.reduce((text, mark) => text.replaceAll(mark, SPENT), String(body));
// ASSUMPTION: three retries outlast a passing fault, and a root that still
// times out after them does so because of its own work, such as a test it
// added that hangs. Without a limit such a root would be retried on every
// build run for ever.
export const TIMEOUT_RETRIES = 3;

// ASSUMPTION: a stop names its timeout in these words. Archon writes "timed
// out after <n>ms" for a node and "(timed out)" for a provider command it
// killed, and scripts here write "timeout". A reason that only mentions a
// timeout costs at most TIMEOUT_RETRIES more tries.
export const isTimeout = (reason) => /\btimed out\b|\btimeout\b/iu.test(String(reason ?? ""));

// Which hold a stop gets: `stuck` when the root is not tried again, and
// `timeouts` as the count of retries a timeout already had when that is
// why. `comments` are the issue's, with the retry notes of earlier holds.
export function holdKind(reason, comments) {
  const has = (mark) => comments.filter(({ body }) => String(body).includes(mark)).length;
  if (isTimeout(reason)) {
    const timeouts = has(TIMED_OUT);
    return timeouts >= TIMEOUT_RETRIES ? { stuck: true, timeouts } : { stuck: false };
  }
  return { stuck: has(RETRIED) > 0 };
}

export function heldPark(reason) {
  return {
    blocked: `${HELD}${clipped(oneLine(reason, "the stop gave no reason"))}`,
    unblocks_when:
      "The build queue's next run releases it once, and its queue tries it again. No question is asked. " +
      "Deleting this comment by hand releases it sooner.",
  };
}

export function stuckPark(reason, { timeouts = 0 } = {}) {
  return {
    blocked: `${timeouts > 0 ? STUCK_TIMEOUT : STUCK}${clipped(oneLine(reason, "the stop gave no reason"))}`,
    unblocks_when:
      "Someone removes what stopped it and deletes this comment. Its queue then picks it up again. No question is asked.",
  };
}

// The reason a workflow hold gives, and whether it is the last one, or null
// for any other park.
export function holdOf(blocked) {
  if (blocked.startsWith(HELD)) {
    return { stuck: false, reason: blocked.slice(HELD.length) };
  }
  const last = [STUCK, STUCK_TIMEOUT].find((opening) => blocked.startsWith(opening));
  return last ? { stuck: true, reason: blocked.slice(last.length) } : null;
}

// The note reask posts when it releases a hold, so the issue keeps why it
// was held and the next hold knows the one retry is spent. Its reason is what
// the resolver said the next run should try, so the first step that works on
// the issue after it is handed that reason as its direction (retry.mjs). A
// note with no reason has nothing to hand on, so it starts out used.
export function retryNote(reason) {
  const said = oneLine(reason);
  const timeout = isTimeout(reason);
  return [
    "## Trying again",
    retryState(said ? "pending" : "used"),
    timeout
      ? "The workflow held this issue because a step timed out, and now tries it again. " +
        `A timeout does not count as one of the issue's two tries, but after ${TIMEOUT_RETRIES} such retries it stays held, and still asks no one.`
      : "The workflow held this issue once and now tries it again. If it stops again, it stays held, and still asks no one.",
    `${BECAUSE} ${said || "not stated"}`,
    timeout ? TIMED_OUT : RETRIED,
  ].join("\n\n") + "\n";
}
