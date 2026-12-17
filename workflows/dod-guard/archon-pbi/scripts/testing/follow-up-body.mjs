// The body of a follow-up issue in the shape of archon-home #121, which the
// owner filed by hand for #89. `overrides` replaces the first line, the
// Measured line (without its checkbox) or the notes.
export const LINE =
  'Measured: pick timeouts in the daily review\'s list of failed runs, by `node workflows/dod-guard/archon-daily-review/scripts/review.mjs collect`: "The next daily review over an evening with several working runs shows no pick timeouts."';

export const COMMAND = "node workflows/dod-guard/archon-daily-review/scripts/review.mjs collect";

export const followUpBody = (overrides = {}) =>
  [
    overrides.first ?? "Follow-up of #89, which pull request #108 fixes: a queue's issue pick now ends its tick as busy.",
    "",
    "## Acceptance criteria",
    "",
    `- [ ] ${overrides.line ?? LINE}`,
    "",
    "## Notes",
    "",
    overrides.notes ?? "- This issue changes no code. It stays open until a daily review after a busy evening shows no pick timeouts.",
  ].join("\n");
