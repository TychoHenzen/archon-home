// A pick's own time limit. Archon kills a pick node at 10 minutes and fails
// its run, with an empty output and no root chosen. The Project snapshot makes
// about 200 gh calls in a row, so on a machine busy with other runs it can
// take that long: five queue runs failed that way between 22:26 and 23:56 UTC
// on 2026-12-09. So the pick stops reading at a limit of its own, and the tick
// ends busy with a reason, as a tick with too little GitHub API budget does
// (gh-budget.mjs). The next tick picks again.

const MINUTE_MS = 60_000;

// ASSUMPTION: 8 minutes leaves the pick 2 of Archon's 10 to report. Every
// blocking child process gets only the time left, so setup and post-pick
// checks cannot consume that reporting margin either.
export const PICK_MS = 8 * MINUTE_MS;

// Every reason a pick that ran out of time gives starts this way, so
// daily-review can count the ticks it cost.
export const OUT_OF_TIME = "The pick ran out of time";

const clock = (ms) => new Date(ms).toISOString().slice(11, 16);

export class OutOfTime extends Error {
  constructor(deadline, { cause, pending } = {}) {
    const limit = `${PICK_MS / MINUTE_MS}-minute limit`;
    const boundary = pending ? `while waiting for ${pending}` : "before it finished this pick";
    super(
      `${OUT_OF_TIME}: it reached its ${limit} at ${clock(deadline)} UTC ${boundary}, ` +
        "so this tick picks " +
        "nothing and the next tick picks again",
      { cause },
    );
    this.name = "OutOfTime";
    this.deadline = deadline;
  }
}

export function isOutOfTime(error) {
  return error?.name === "OutOfTime";
}

// Throws OutOfTime once `deadline` (milliseconds since 1970) has passed, so no
// read starts after it. A null deadline never passes: only the pick sets one.
export function inTime(deadline, now = Date.now()) {
  if (deadline !== null && now >= deadline) {
    throw new OutOfTime(deadline);
  }
}

// The whole milliseconds a child process that reads may run, as its timeout,
// or 0, which Node reads as no timeout, for a null deadline. It throws
// OutOfTime when none are left.
export function timeoutFor(deadline, now = Date.now()) {
  inTime(deadline, now);
  return deadline === null ? 0 : Math.ceil(deadline - now);
}

// The OutOfTime to throw for a child process that timeoutFor's timeout
// stopped, or null when `error` is any other failure.
export function stoppedLate(error, deadline) {
  const late = deadline !== null && error?.code === "ETIMEDOUT";
  return late ? new OutOfTime(deadline, { cause: error }) : null;
}

// Runs `work`, and gives back `deferred(error)` instead of throwing when it ran
// out of time, as gh-budget.mjs's unlessShort does for a short budget.
export function unlessLate(work, deferred) {
  try {
    return work();
  } catch (error) {
    if (isOutOfTime(error)) {
      return deferred(error);
    }
    throw error;
  }
}

// Add the operation's name without changing how pickRead recognizes a timeout.
export function waitingFor(deadline, pending, operation) {
  try {
    return operation();
  } catch (error) {
    const late = isOutOfTime(error) ? error : stoppedLate(error, deadline);
    if (!late) throw error;
    throw new OutOfTime(late.deadline, { pending, cause: error });
  }
}
