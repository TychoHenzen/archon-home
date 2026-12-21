// What a queue hands back: its text shaped for a park comment or a message,
// the park and stop actions, and the reason a queue was sent a root.

// Why a queue was sent the root: the refine queue's reason to refine a held
// root one step ahead (queue.mjs aheadOf), or what holds or ranks it.
export const whyOf = (group) => group.ahead || group.reasons.join("; ") || group.status;

export function park(issue, blocked, unblocksWhen) {
  return { action: "park", issue, blocked, unblocks_when: unblocksWhen };
}

// `at` is where the root is now, in queueOf's terms, or "missing" when the
// Project has no such root, so the step's output says where the root went.
export function stop(issue, reason, at) {
  return { action: "stop", issue, reason, at };
}

// park.mjs takes each reason as one nonblank line; a stage's prose may span several or be empty.
export function oneLine(text, fallback = "") {
  return (
    String(text ?? "")
      .replace(/\s+/gu, " ")
      .trim() || fallback
  );
}

// A message the owner reads in Archon keeps its paragraphs: each line is
// trimmed and squeezed, and blank lines between paragraphs collapse to one.
// Only the park comment on the issue needs one line, and waitingPark makes it.
export function paragraphs(text, fallback = "") {
  const lines = String(text ?? "")
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim());
  return (
    lines
      .join("\n")
      .replace(/\n{3,}/gu, "\n\n")
      .trim() || fallback
  );
}
