# Refine the captured issue

Read `$PACK_DIR/archon-quick-pbi/stage-rules.md` and follow it. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/refine-backlog-item/SKILL.md`
and follow it for issue #$INPUTS.issue, through "Apply labels and verify",
so the issue ends in Todo.

Final pass: $INPUTS.final

Transcript of this refinement's answer round, empty on the first pass:
$INPUTS.transcript

- The issue's `## Context` holds quick-pbi's interview contract. The
  decisions it quotes as the person's are user decisions. The rest is
  interview research and a proposed plan: evidence you check against the
  code like any other, not requirements you must keep.
- Carry out "Research and discovery triage" yourself, in its order: plan the
  questions, investigate code, callers and tests, then decide the
  classification and criteria.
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

Declare `done` only after the final Project status reads back `Todo`.
