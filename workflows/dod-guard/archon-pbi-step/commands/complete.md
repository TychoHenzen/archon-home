# Complete the pull request

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/complete-pr/SKILL.md` and follow it for pull request
#$INPUTS.pull_request. Its guarded merge is the acceptance boundary dod-guard's
goal-sdlc authorizes: run it without asking. The workflow has checked out the pull
request's head branch.

Declare `advanced` once the merge, the issue state, the branch deletion and the
Project readback are confirmed. These stops have their own owners, so declare
them `advanced` with the stop code first in `summary`: `merge_conflict` and
`conflict-triaged` (the next iteration triages or resubmits), and
`required_check_failed` naming the failing job (the next iteration repairs
it). Declare `blocked` on any other stop.
