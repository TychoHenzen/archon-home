// The words for a process that ran out of memory (#246, #249). A shortage like that passes in seconds,
// so gh-read.mjs asks a read again on it and retry-move.mjs asks a move again on it, and backlog.mjs
// names it in the message of a read that failed on every try. This module imports nothing, so each of
// those can import it without a cycle.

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

export const saysNoMemory = (text) => OUT_OF_MEMORY.some((pattern) => pattern.test(text));

// The line that names a memory shortage, or "". Node and Go can print it below
// their first line.
export const shortageLine = (text) => String(text ?? "").split("\n").find(saysNoMemory)?.trim() ?? "";
