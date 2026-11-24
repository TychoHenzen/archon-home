# Fix the review findings

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/fix-pr-review/SKILL.md` and follow it for pull request
#$INPUTS.pull_request and findings `$INPUTS.finding_ids`. The workflow has
checked out the pull request's head branch.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Carry out each per-finding fix plan yourself. Its "Rebind the handoff" section
rewrites the checkpoint at the new head, so run no submit-draft-pr after it.

Declare `advanced` once every named finding is fixed or declined with
evidence and its thread is resolved. Declare `blocked` on any stop the skill
names.
