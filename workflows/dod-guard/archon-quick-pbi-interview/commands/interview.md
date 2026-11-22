# Interview the request

Read `$PACK_DIR/archon-quick-pbi/stage-rules.md` and follow it. Then read
`C:/Users/siriu/.claude/skills/interview/SKILL.md` and follow its steps 1 to
5 for the request below. Step 6 belongs to this workflow: capture and
refinement take the contract after you.

The request, the message that started this run:

$ARGUMENTS

Final pass: $INPUTS.final

Transcript of the rounds so far, empty on the first pass: $INPUTS.transcript

When the transcript path is not empty, read the file first. Each answer in it
settles the questions it replies to.

## Where this run differs from the skill

- Ask through the round in the stage rules, not in conversation. It replaces
  the skill's preference for one question at a time. The run allows two
  rounds in all, so ask every independent question you already have now.
- One cycle delivers one PBI. When the request holds several outcomes that
  could each ship alone, ask which one this run delivers, as a High risk
  question. On a final pass, declare `blocked` and name them.
- The workflow asks for the contract as a file, so the skill's "save only when
  requested" is met: write it to `$ARTIFACTS_DIR/quick-pbi/contract.md`. Head
  it `# Interview contract (quick-pbi)` and keep the skill's parts. Quote each
  decision the person gave in the transcript word for word and mark it as
  theirs. Everything else is your research, recommendation or assumption,
  and the file says which.
- Write the requirements in the form dod-guard refinement keeps:
  - Open each with `R-1`, `R-2`, and so on, dod-guard's id form, not `R1`.
  - Each is one observable behavior, stated with SHALL or MUST.
  - Each has at least one named GIVEN / WHEN / THEN scenario. Cover the edge
    or error case a wrong implementation would most likely break, not only
    the happy path.
  - Acceptance ids are `AC-1`, `AC-2`, and so on, each citing the
    requirements it proves.
  - The how (files, libraries, schema) stays in the decisions and the plan,
    never in a requirement.
- Put the ordered plan of step 4 in the same file under `## Proposed plan`,
  marked as a proposal that refinement validates against the code.
- Step 5's challenge is a self-review, because this session has no
  subagents. Say so in the file.
- Change nothing else: no issue, no branch, no commit, and no file in the
  checkout.

Declare `done` once the contract file is written and self-reviewed.
