// The first line a command printed, and a failed command's reply as one line.
// They are a leaf of their own so that a reader of Archon's replies (archon.mjs)
// loads nothing of dod-guard: backlog.mjs, where they began, reaches gh-read.mjs,
// which loads dod-guard at import (#267).

export const firstLine = (text) =>
  String(text ?? "")
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

// A command that could not start says why only in `error`.
export const replyLine = (reply) =>
  firstLine(reply.stderr) || firstLine(reply.stdout) || reply.error?.message || `exit ${reply.status}`;
