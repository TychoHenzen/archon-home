import { record } from "./github.mjs";

export const QUEUE = {
  repository: "o/r",
  base: { branch: "main", sha: "abc123" },
  records: [
    { ref: "12/100/0", issue: 12, run: "run-100", queue: "build", ...record("A") },
    { ref: "12/100/1", issue: 12, run: "run-100", queue: "build", ...record("B") },
    { ref: "15/200/0", issue: 15, run: "run-200", queue: "merge", ...record("C") },
  ],
};
const blank = { kind: "", repository: "", title: "", idea: "", context: "", questions: [], issue: 0, comment: "" };
export const FILE = {
  ...blank,
  key: "retry-flag-comment",
  refs: ["12/100/0", "12/100/1"],
  outcome: "file",
  reason: "real at main and not tracked",
  kind: "housekeeping",
  repository: "o/r",
  title: "Housekeeping: sync comments",
  idea: "The sync comments match the flags cli.ts parses.",
  context: "src/a.ts:1 names --retries.\n## Not a section",
  questions: ["(Low) Rename or remove the flag?"],
};
export const TRACK = {
  ...blank,
  key: "known-sync-gap",
  refs: ["15/200/0"],
  outcome: "track",
  reason: "#20 covers it",
  kind: "player",
  repository: "o/r",
  issue: 20,
  comment: "Also at src/a.ts:1",
};
export const DROP = { ...blank, key: "fixed-at-base", refs: ["15/200/0"], outcome: "drop", reason: "fixed at main" };
