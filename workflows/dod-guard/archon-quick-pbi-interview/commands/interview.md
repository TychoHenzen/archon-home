# Interview the request

Read `$PACK_DIR/archon-quick-pbi/stage-rules.md` and follow it. Then read
`C:/Users/siriu/.claude/skills/interview/SKILL.md` and follow its steps 1 to
5 for the request below. Step 6 belongs to this workflow: it files your PBI
as one issue, and refinement takes the issue after you.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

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
- The whole request is one PBI. Its scope is everything the request asks
  for, and its delivery covers all of it. Never ask the person to pick, rank,
  split or defer parts of it, and never move a part to a non-goal or a later
  PBI unless the person said so. A request that seems large is still one PBI:
  the plan orders the work, and refinement sizes it.
- Nobody watches the delivery. After this interview and refinement, the
  build and merge queues implement, review and merge it unattended and stop
  on any decision they cannot make. Settle these now, as questions when the repository does
  not answer them:
  - How the run proves each requirement with nobody at a screen or browser:
    an automated check the run can execute, or a check the person runs after
    the merge. Name which, per requirement that needs more than a unit test.
  - What live state the run may touch: running servers or processes,
    installed files outside the checkout, user data, accounts, or anything
    else it could break or restart. Default to touching none of it, and
    proving the change on an isolated copy.
- Change nothing else: no issue, no branch, no commit, and no file in the
  checkout.

## The PBI file

The workflow files this file as the issue, word for word, so write it in the
issue's layout. Write it to `$ARTIFACTS_DIR/quick-pbi/pbi.md`, ASCII only:

1. Line 1 is `# ` and the issue title: the request's outcome in a few words.
2. `## Idea`: the requested outcome in the person's terms, one paragraph.
3. `## Context`: one line saying this is the interview contract from
   quick-pbi, then the contract. Every heading inside it is `###` or deeper,
   so the whole contract stays under `## Context`.
4. `## Open questions`, only when a question is still open on a final pass
   and it is not material. Give each its risk.

The first section of the contract is `### Request`: the message that started
this run, word for word, in a quoted block. Then the skill's parts. Quote each
decision the person gave in the transcript word for word and mark it as
theirs. Everything else is your research, recommendation or assumption, and
the file says which.

Write the requirements in the form dod-guard refinement keeps:

- Open each with `R-1`, `R-2`, and so on, dod-guard's id form, not `R1`.
- Each is one observable behavior, stated with SHALL or MUST.
- Each has at least one named GIVEN / WHEN / THEN scenario. Cover the edge
  or error case a wrong implementation would most likely break, not only the
  happy path.
- Acceptance ids are `AC-1`, `AC-2`, and so on, each citing the requirements
  it proves and saying how the run proves it, as settled above.
- The how (files, libraries, schema) stays in the decisions and the plan,
  never in a requirement.

Put the ordered plan of step 4 under `### Proposed plan`, marked as a
proposal that refinement validates against the code. Step 5's challenge is a
self-review, because this session has no subagents. Say so in the file.

Declare `done` once the PBI file is written and self-reviewed.
