// Runs a move on GitHub again when it failed for a reason that passes on its
// own (#246): what the reads already try again (gh-read.mjs), and a process
// that ran out of memory. The move must be safe to run twice.
import { isTransientFailure, sleep } from "./gh-read.mjs";

// The pauses the reads use as of #246, kept here because the issue asks for
// five tries, and an older dod-guard copy holds a shorter list.
const PAUSES_MS = [2_000, 8_000, 30_000, 60_000];

// ASSUMPTION: the words gh (Go), Node and Windows use for a process that ran
// out of memory. 3221225495 and 3221225773 are the exit statuses Windows
// gives for no memory and a full commit limit, which can end a child with no
// output at all.
const OUT_OF_MEMORY = [
  /cannot allocate memory/iu,
  /out of memory/iu,
  /\bENOMEM\b/u,
  /errno=1455\b|paging file is too small/iu,
  /\bexit(?:ed with)? 3221225(?:495|773)\b/u,
];

const saysNoMemory = (text) => OUT_OF_MEMORY.some((pattern) => pattern.test(text));

// The line that names a memory shortage, or "". Node and Go can print it below
// their first line.
export const shortageLine = (text) => String(text ?? "").split("\n").find(saysNoMemory)?.trim() ?? "";

export function isPassingFailure(error) {
  const text = [error?.message ?? error, error?.stderr].filter(Boolean).join("\n");
  return isTransientFailure(text) || saysNoMemory(text);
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
