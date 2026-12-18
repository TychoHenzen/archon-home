import { issueTextOf } from "../issue-text.mjs";
import { record } from "./comments.mjs";

export const QUEUE = {
  repository: "o/r",
  base: { branch: "main", sha: "abc123" },
  records: [
    { ref: "12/100/0", issue: 12, run: "run-100", queue: "build", ...record("A") },
    { ref: "12/100/1", issue: 12, run: "run-100", queue: "build", ...record("B") },
    { ref: "15/200/0", issue: 15, run: "run-200", queue: "merge", ...record("C") },
  ],
};
const blank = {
  kind: "",
  repository: "",
  title: "",
  idea: "",
  context: "",
  questions: [],
  items: [],
  issue: 0,
  comment: "",
};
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
  items: [
    { refs: ["12/100/0"], text: "src/a.ts:1 names --retries, which cli.ts no longer parses." },
    { refs: ["12/100/1"], text: "- The sync comment in src/b.ts:2 still says --retries." },
  ],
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
// A queue of `count` records found by one run on issue 12, and a housekeeping
// filing that covers all of them with one item each, `width` characters wide
// (a record's text in a sentence that repeats, so each item reads as one line).
export const WIDE = (count, width = 540) => {
  const refs = Array.from({ length: count }, (_, at) => `12/100/${at}`);
  const found = (ref, at) => ({ ref, issue: 12, run: "run-100", queue: "build", ...record(`R${at}`) });
  const queue = { ...QUEUE, records: refs.map(found) };
  const items = refs.map((ref, at) => {
    const head = `Item ${at} names a flag that cli.ts no longer parses, `;
    const text = `${head}${"and a comment still says so, ".repeat(Math.ceil(width / 29))}`;
    return { refs: [ref], text: `${text.slice(0, width - 1)}.` };
  });
  return { refs, queue, items, filing: { ...FILE, refs, items } };
};
// A player write-up of the first record of QUEUE, with a context long enough
// that the issue body it becomes is `length` characters.
export const PLAYER = (length, given = {}) => {
  const base = { ...FILE, key: "player-defect", refs: ["12/100/0"], kind: "player", title: "A defect", items: [], questions: [], context: "c", ...given };
  const short = issueTextOf(QUEUE)(base).body.length;
  return { ...base, context: "c".repeat(1 + length - short) };
};
export const DROP = { ...blank, key: "fixed-at-base", refs: ["15/200/0"], outcome: "drop", reason: "fixed at main" };
