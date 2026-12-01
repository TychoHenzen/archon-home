# Simplify the code a spec build wrote

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`.

Issue #$INPUTS.issue in $INPUTS.repository was built test first, one
example at a time, on branch `$INPUTS.branch`. Every example's test passes.
Each turn wrote the least code for one test, so the branch may now hold
duplication, a helper only one caller uses, a layer that only passes calls
on, or code the finished design does not need.

Read the branch's change (`git diff origin/main...HEAD`, or against the
repository's default branch), the issue, and the repository's instructions
and coding standard.

## The refactor

- Make the branch's production code smaller and plainer without changing
  what it does: merge duplicates, inline what has one caller and no reason
  to stand alone, remove code nothing reaches, and use what the repository
  already has in place of anything the branch rebuilt.
- Change only code the branch added or changed, and code it made redundant.
- Never change `UnitTests/` or `Game/Smoke/`. The tests are the contract.
- When nothing is worth changing, change nothing. That is a good result.
- Do not commit. Leave your changes in the working tree.

## What the workflow checks

Once you declare, a script keeps your refactor only when the tests are
untouched, the production code has no more lines than before, and the
format, the build with warnings as errors, every test with the coverage
gate and the smoke run all pass. Anything else is thrown away, and the
branch stays as the examples left it. Run the gates yourself before you
declare.

Declare `done` with what you changed and why in `summary`, or `unchanged`
when you changed nothing.
