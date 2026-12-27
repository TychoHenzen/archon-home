# Refine one root

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/skills/refine-backlog-item/SKILL.md` and follow it for issue
#$INPUTS.issue.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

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
- When the direction says the owner replied on the issue after its latest
  refinement, it carries each reply in the owner's own words. A reply that
  overrules a decision or a result changes what rests on it, and nothing
  else. A reply that overrules nothing changes nothing: leave the body as
  it is, and say so in `summary`. Leave a Todo root at Todo.
- Keep every `<!-- pbi-discovery <ref> -->` line of the body in every body
  you write. pbi-discovery-queue put them there, and the build queue reads
  them to start the owner's issues before discovery's.
- When the body's first line is `<!-- archon:spec kind=chore -->`, keep that
  line first in every body you write. refine-spec put it there. In a spec
  queue a chore reaches this stage only when it already has step plans or
  sub-issues, and those keep it on the plan path, so refine it and correct
  its step plans as you would for any other issue. A chore with neither goes
  to refine-spec and the plain build instead.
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

Refinement asks no one. Where the skill would hold a clarification round,
decide each question yourself, as the stage rules' "No one is watching"
says: take the option you would recommend and finish the refinement. Post
the decisions as one `## Refinement decisions` comment, one numbered line
each: the question in a few words, the choice, and why. The owner overrules a
decision by writing a plain reply on the issue. The queues send the issue back
to refinement before its build starts, and that refinement reads the reply as
its direction. Declare `blocked` only for what the stage rules allow.
