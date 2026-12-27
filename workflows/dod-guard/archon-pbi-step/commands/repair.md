# Repair a failed required check

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
stage 6 of `$INPUTS.dod_guard/skills/quick-pbi/SKILL.md` and follow its
`required_check_failed` recovery for pull request #$INPUTS.pull_request of
issue #$INPUTS.issue. The workflow has checked out the pull request's head
branch.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Read the failing job, fix its cause on this branch with a normal commit, and
push. Never weaken, skip or delete a test just to make the job pass. If a
test expects behavior that the issue changes or removes, the test is out of
date. Rewrite it to match what the issue asks for, or delete it if the issue
removes the behavior. In your summary, name the test and quote the part of
the issue that justifies the change. Then rebind the handoff and
Preflight checkpoint to the new head by following
`$INPUTS.dod_guard/skills/submit-draft-pr/SKILL.md` in Update mode. Run no review.

Declare `advanced` once the new head is pushed and its checkpoint is read
back; the next iteration waits for its checks through complete-pr. Declare
`blocked` when the cause is not fixable on this branch, naming the failing job.
