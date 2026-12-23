// A composite request and a split of it, for the slices tests: write-off #129
// asked for the worth of a box and the worth of a part in one issue.
import { issueOf } from "./slices-github.mjs";

export const REQUEST = [
  "## Idea",
  "",
  "A box should show the value of the items inside it.",
  "A part should show its part value next to its scrap value.",
  "",
  "## Context",
  "",
  "- The owner wants this before the milestone work.",
].join("\n");

const example = (id, name) =>
  `### ${id}: ${name}\n\nThe player looks at it and reads "Worth 45 credits".\n\nWithout this change, the player cannot tell.\n\nSource: "x" (issue body)`;

export const sliceBody = (id, result, extra = "") =>
  [
    "<!-- archon:spec kind=feature -->",
    "## Goal\n\nThe player can read what it is worth.",
    `## Examples\n\n${example(id, "Reading the worth")}`,
    `## Acceptance criteria\n\n- [ ] ${id}: ${result}${extra}`,
    "## Out of scope\n\n- Selling anything.",
  ].join("\n\n");

const LABELS = ["Prio 3 - Normal", "Effort 3 - Medium", "enhancement"];

const slice = (key, id, lines, fields = {}) => ({
  key,
  title: `The player reads the worth of ${key}`,
  gives: `The player reads what ${key} would sell for.`,
  labels: LABELS,
  lines,
  needs: [],
  body: sliceBody(id, `the ${key} show their worth.`),
  ...fields,
});

export const planOf = (fields = {}) => ({
  slices: [slice("boxes", "E1", "3"), slice("parts", "E2", "4", { needs: ["boxes"] })],
  context: "8",
  whole: { slice: "parts", criterion: "E2: the parts show their worth." },
  ...fields,
});

// The original, #10, waits for #7, and #8 waited for a blocker that closed.
export const board = (original = {}) => [
  issueOf(7),
  issueOf(8, { state: "closed" }),
  issueOf(10, { body: REQUEST, blockedBy: [7, 8], ...original }),
  issueOf(11),
];
