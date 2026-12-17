// What the follow-up tests share: issue #89 of o/r, as it was refined before
// #163, and its draft pull request #108 (the numbers of the case that led to
// #163).
export const REPOSITORY = "o/r";
export const ISSUE = 89;
export const PULL = 108;
export const FILED = 200;

export const WORDS = "The next daily review over an evening with several working runs shows no pick timeouts.";
export const WHAT = "pick timeouts in the daily review's list of failed runs";
export const COMMAND = "node workflows/dod-guard/archon-daily-review/scripts/review.mjs collect";
export const LINE = `Measured: ${WHAT}, by \`${COMMAND}\`: ${WORDS}`;

const E1 = "E1: A queue's issue pick that runs out of its limit ends its tick as busy.";
const KEEPS = "Keeps: a pick that finishes in time still ends its tick as before.";
export const MEASURED = `Measured: ${WORDS}`;
export const OUT_OF_SCOPE = "- A change to the merge check.";

// An issue refined before #163, with the after-merge line on its checklist.
export const ISSUE_BODY = [
  `## Request\n\n> ${WORDS}\n`,
  `## Acceptance criteria\n\n- [ ] ${E1}\n- [ ] ${KEEPS}\n- [ ] ${MEASURED}\n`,
  `## Out of scope\n\n${OUT_OF_SCOPE}\n`,
].join("\n");

// Its draft pull request: the other lines ticked and the Measured line left
// unticked, because no command at the head can show it.
export const PULL_BODY = [
  "## Summary\n\nEnds a timed-out pick as busy.\n",
  `## Acceptance criteria\n\n- [x] ${E1}\n- [x] ${KEEPS}\n- [ ] ${MEASURED}\n`,
  "## Convergence\n\n- Handoff: none, ordinary path\n",
].join("\n");
