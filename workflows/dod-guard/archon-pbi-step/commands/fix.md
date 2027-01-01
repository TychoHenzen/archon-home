# Fix the review findings

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/skills/fix-pr-review/SKILL.md` and follow it for pull request
#$INPUTS.pull_request and findings `$INPUTS.finding_ids`. The workflow has
checked out the pull request's head branch.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Carry out each per-finding fix plan yourself. Its "Rebind the handoff" section
rewrites the checkpoint at the new head, so run no submit-draft-pr after it.

Every originally selected finding is actionable regardless of severity. Do not skip a MINOR finding, defer an original finding merely to satisfy the step budget, or start a second formal review. Declare `advanced` once every named finding is fixed or legitimately declined with evidence and its thread is resolved; the next route rereads outstanding threads. Declare `blocked` on any genuine stop the skill names, preserving all verified fixes and unresolved original threads.
