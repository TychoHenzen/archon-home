# Triage a merge conflict

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/standards/conflict-triage.md` and follow it for pull request
#$INPUTS.pull_request, which conflicts with its base. The workflow has checked
out the pull request's head branch. Carry out its plan, investigate, judge and
apply roles yourself, in its order.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Declare `advanced` once the resolved head is pushed and read back; the next
iteration resubmits it in Update mode. Declare `blocked` on the verification
stop or any other stop the standard names.
