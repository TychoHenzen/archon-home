# Refine one root

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/refine-backlog-item/SKILL.md` and follow it for issue
#$INPUTS.issue.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Why the queue sent it here: $INPUTS.reason

- When that reason names `step-plan-missing`, write only the missing step
  plans and leave the Status unchanged, as `dod-guard:quick-pbi` stage 3 says.
- When that reason names `plan-defect`, correct only the part it names and
  leave the Status unchanged. For a step plan, post the corrected plan as a
  new `## Step plan: <task-id>` comment (the newest one per task wins) whose
  `File:` lines name every file the change creates, edits, moves or deletes,
  both sides of each rename included. For an acceptance-matrix row whose
  proof is a check that only runs on a pull request, move that check out of
  the matrix to the pending exact-head CI that next-ticket's "Verify" names,
  with a guarded edit of the issue body.
- When it names refinement reasons from the selector, fix those, and leave a
  Todo root at Todo.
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
- When the research meets "Close instead of refining", close the issue as
  that section says and declare `closed`, never `advanced`: `summary` names
  the case, the evidence, and for a duplicate the issue it duplicates. A close
  whose readback disagrees is `blocked`, with what the readback showed.

Refinement allows one batched clarification round. Record every independent
question on the issue as the skill says, leave the Status where the skill
leaves it, and declare `blocked`. `blocked` says what refinement could not
settle on its own, and `question` holds every question, numbered, each with
the choices you see, what each one leads to, and the one you recommend. The
workflow answers what the issue and the repository settle, asks the owner in
Archon only what the owner alone can answer, and the next refinement reads
the answer as its direction.
