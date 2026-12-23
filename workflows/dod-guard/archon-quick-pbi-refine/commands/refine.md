# Refine the run's issue

Read `$PACK_DIR/archon-quick-pbi/stage-rules.md` and follow it. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/refine-backlog-item/SKILL.md`
and follow it for issue #$INPUTS.issue, through "Apply labels and verify",
so the issue ends in Todo.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Final pass: $INPUTS.final

Transcript of this refinement's answer round, empty on the first pass:
$INPUTS.transcript

- When quick-pbi filed the issue, its `## Context` holds the interview
  contract. The decisions it quotes as the person's are user decisions,
  including how each requirement is proven and what live state the run may
  touch. The rest is interview research and a proposed plan: evidence you
  check against the code like any other, not requirements you must keep.
- The whole issue is one PBI, delivered by one pull request. Sub-issues
  inside it are fine. Never move part of its scope to a non-goal or a later
  PBI unless the person decided so, and never split it into separately
  deliverable issues: when the whole scope is more than one pull request can
  deliver (Effort 13), leave the issue in Backlog and declare `blocked` with
  that finding.
- Carry out "Research and discovery triage" yourself, in its order: plan the
  questions, investigate code, callers and tests, then decide the
  classification and criteria.
- Plan from reading the code. Never carry out a plan, or any part of it, to
  try it: no copy of the repository, no applied edits, and no build or test
  run of the planned change or of the base. Implementation does the work once
  and runs every check, and a plan it cannot carry out comes back here as a
  plan defect, which costs far less than doing the work twice. The skill's
  "Signature dry run" of empty headers is the only trial. State each step's
  expected result from the code (which tests fail before it and pass after
  it, and that the build succeeds), never as a count only a run would show.
- User constraints take the skill's interactive route, through the round in
  the stage rules, and never the advisor route: the person who started this
  run answers them. Ask only what the contract and the code leave open.
- Before you return questions, write what you found to
  `$ARTIFACTS_DIR/quick-pbi/refine-notes.md`: the evidence, the draft triage,
  and what each question's answer would change. The next pass is a fresh
  session and starts from that file instead of researching again.
- When the transcript is not empty, read it and `refine-notes.md` first,
  record the answers as the skill's `interview-contract` note, and finish the
  refinement.
- A final pass that still lacks a material answer leaves the issue in
  Backlog with the gap documented, as the skill says, and declares
  `blocked`.
- When the research meets the skill's "Close instead of refining", the
  person who asked for this work is on hand, so ask before you close: one
  question in the round that names the case and the evidence and offers to
  close the issue. Close it only on the person's yes in the transcript, as
  that section says, and declare `closed`: `summary` names the case, the
  evidence, and for a duplicate the issue it duplicates. When they say what
  is still missing instead, refine the issue with that answer. A final pass
  that meets a close the person was never asked about declares `blocked`
  with the finding and leaves the issue in Backlog. A close whose readback
  disagrees is `blocked`, with what the readback showed.

Declare `done` only after the final Project status reads back `Todo`.
