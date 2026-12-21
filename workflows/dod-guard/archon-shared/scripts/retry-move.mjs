// Runs a move on GitHub again when it failed for a reason that passes on its
// own (#246): what the reads already try again (gh-read.mjs, which since #249
// includes a process that ran out of memory). The move must be safe to run
// twice.
import { isTransientFailure, sleep } from "./gh-read.mjs";

// The pauses the reads use as of #246, kept here because the issue asks for
// five tries, and an older dod-guard copy holds a shorter list.
const PAUSES_MS = [2_000, 8_000, 30_000, 60_000];

export function isPassingFailure(error) {
  const text = [error?.message ?? error, error?.stderr].filter(Boolean).join("\n");
  return isTransientFailure(text);
}

// Five tries in all, with the reads' pauses between them. Any other failure,
// and the last try's, is thrown as it is.
export function retryingMove(move, { pause = sleep } = {}) {
  for (const milliseconds of PAUSES_MS) {
    try {
      return move();
    } catch (error) {
      if (!isPassingFailure(error)) {
        throw error;
      }
      pause(milliseconds);
    }
  }
  return move();
}
