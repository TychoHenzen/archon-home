# Refine one root

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/refine-backlog-item/SKILL.md` and follow it for issue
#$INPUTS.issue.

Why the queue sent it here: $INPUTS.reason

- When that reason names `step-plan-missing`, write only the missing step
  plans and leave the Status unchanged, as `dod-guard:quick-pbi` stage 3 says.
- When it names refinement reasons from the selector, fix those, and leave a
  Todo root at Todo.
- Carry out "Research and discovery triage" yourself, in its order: plan the
  questions, investigate code, callers and tests, then decide the
  classification and criteria.
- When the research meets "Close instead of refining", close the issue as
  that section says and declare `closed`, never `advanced`: `summary` names
  the case, the evidence, and for a duplicate the issue it duplicates. A close
  whose readback disagrees is `blocked`, with what the readback showed.

Refinement allows one batched clarification round. Record every independent
question on the issue as the skill says, leave the Status where the skill
leaves it, and declare `blocked`: `blocked` names the number of questions and
that they are on the issue, and `unblocks_when` says the owner answers them
there.
