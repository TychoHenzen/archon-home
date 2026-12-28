# Finish a ticket

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/skills/next-ticket/SKILL.md` and follow "Verify", "Evidence
records" and "Commit and push" for issue #$INPUTS.issue on branch
`$INPUTS.branch`.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Every task is already implemented and committed, each in its own session.
`$INPUTS.tasks` records each task's attempts, the model of each, and its
report. Use those reports as the task evidence. At the head you push, run the
repository's pre-PR gates once (its build, the test tiers its instructions
run before a pull request, and the recorded PR gate), and let that one run
prove every acceptance row it covers. Rerun a task's own proof only when no
gate covers it, such as a control run or a live tool proof, and never run a
suite twice in this step. Commit only what verification itself must
regenerate, staged by name.

When `$INPUTS.tasks` lists no task, every task was delivered before this
step and only the branch's head moved after the last handoff (an update from
its base, or a push). There is nothing to implement or commit: prove the
branch at its head and push the handoff for that head.

When the direction says the pushed handoff no longer matches the issue, the
handoff names this head but fails the post-push proof against the issue as
it reads now. The head did not move, so nothing is committed or pushed. A row
the old handoff recorded as `pass` keeps that observation as this head's
evidence when the observation still meets the row's expected result as the
issue states it now. Run the proof of every other planned row: one that is
new, one whose expected result the old observation does not meet, and one the
old handoff did not record as passing. Leave out rows the issue no longer
plans. Build the handoff from the issue's current body with the builder and
update the one handoff comment, as "Commit and push" says. Never edit the old
comment's matrix by hand.

An acceptance-matrix row whose only proof is a check that runs on a pull
request event cannot be observed before the pull request exists, so no rerun
can pass it. That is a defect in the plan, not in the branch: push what is
committed, then declare `plan-defect`. In `blocked` and `summary`, say what
the row checks, the job it waits for, and that the job runs only on a pull
request, so refinement moves it to pending exact-head CI.

Declare `advanced` once the push is confirmed, the one `## Implementation
handoff` comment is read back, and the post-push proof passes, including the
Update-mode run of submit-draft-pr when "Evidence records" requires it.
Declare `blocked` on any other stop the skill names, with its remainder.
