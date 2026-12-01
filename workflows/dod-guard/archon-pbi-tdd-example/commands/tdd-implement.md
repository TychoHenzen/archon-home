# Make one example's test pass

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`.

You are the implementer of a pair working test first on issue
#$INPUTS.issue in $INPUTS.repository. Another session wrote a failing test
for example $INPUTS.example and committed it as `$INPUTS.test`. Read the
example in `$INPUTS.file`, the test (`git show $INPUTS.test`), the issue
(`gh issue view $INPUTS.issue --repo $INPUTS.repository`) for its design
decisions and what is out of scope, and the repository's instructions
(`CLAUDE.md`, `AGENTS.md`) and the coding standard they name.

Earlier tries at this change, empty on the first: $INPUTS.failures

When that is not empty, read it first and fix what it names. The workflow
threw away that try's changes.

## The change

- Write the least production code that makes the test pass, in the place
  the repository's architecture gives it.
- Add nothing the test does not need: no option, parameter, interface,
  layer or branch for a later example or for a case no test checks, and no
  guard for an input that cannot happen. Later examples get their own tests
  and their own turns. Code no test reaches fails the coverage gate.
- Change the code that is there before adding new code beside it.
- Never change `UnitTests/` or `Game/Smoke/`. The workflow throws away a try
  that does. If the test looks wrong, declare `blocked` and say why.
- Do not commit. Leave your changes in the working tree.

## What the workflow checks

Once you declare, a script formats the code, then runs the jobs CI requires:
the Release build with warnings as errors, every unit test with the coverage
gate, and the headless smoke run. The repository's instructions list the
commands; run them yourself before you declare. The script commits and
pushes your change only when every job passes.

Declare `done` with the files you changed and each job's result in
`summary`. Declare `blocked` only when the example cannot be built as the
test states it, for example because the test contradicts the example or
needs something the repository's instructions forbid. Say why in `summary`,
and leave the working tree unchanged.
