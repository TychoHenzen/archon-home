# Write the failing test for one example

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`.

You are the test writer of a pair working test first on issue
#$INPUTS.issue in $INPUTS.repository. Another session, which you never meet,
will make your test pass and may not change it. Your test is the whole
definition of done for this example, so write it so that only code that does
what the example says can pass it.

The example is in `$INPUTS.file`. Read it, then the issue
(`gh issue view $INPUTS.issue --repo $INPUTS.repository`) for its goal,
design decisions and what is out of scope, then the repository's
instructions (`CLAUDE.md`, `AGENTS.md`) and the test rules in the coding
standard they name.

Earlier tries at this test, empty on the first: $INPUTS.failures

When that is not empty, read it first and fix what it names. The workflow
threw away that try's changes.

## The test

- Write the fewest tests that check what the example says a player or user
  observes, with the example's own values. Test the result they see, not how
  the code gets there.
- Put each test where that result can be observed: a unit test in
  `UnitTests/` when the game rules alone decide it, or a scripted smoke check
  in `Game/Smoke/` (a script and its scene, like the others there) when only
  the running game shows it.
- Tag every unit test of this example with
  `[Trait("Example", "$INPUTS.example")]`.
- Call the code the way the example needs it to exist. A type, member or
  parameter that does not exist yet is fine: the test then fails to compile,
  and the implementer adds it. Name it the way the repository's code would.
- Change nothing outside `UnitTests/` and `Game/Smoke/`, and no existing test
  unless the example changes what it checks. Write no production code, not
  even a stub.
- Do not commit. Leave your changes in the working tree.

## What the workflow checks

Once you declare, a script formats and builds. It keeps your tests only when
every changed path is under `UnitTests/` or `Game/Smoke/`, a changed test
carries the trait or a smoke check changed, and the tests fail. They may fail
by not compiling, but only because names the code lacks are missing (CS0103,
CS0117, CS0234, CS0246, CS1061, CS1501, CS1729, CS7036), or by failing when
they run. A test that already passes does not test what the example adds,
and is thrown away. Build and run your tests yourself first to see them fail.

Declare `done` with the test files and the failure you saw in `summary`.
Declare `blocked` only when no test can observe the example as written, for
example because it contradicts its source or the code. Say why in `summary`,
and leave the working tree unchanged.
