# Finish a ticket

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/next-ticket/SKILL.md` and follow "Verify", "Evidence
records" and "Commit and push" for issue #$INPUTS.issue on branch
`$INPUTS.branch`.

Every task is already implemented and committed, each in its own session.
`$INPUTS.tasks` records each task's attempts, the model of each, and its
report. Use those reports as the task evidence and run each proof again
yourself at the head you push. Commit only what verification itself must
regenerate, staged by name.

Declare `advanced` once the push is confirmed, the one `## Implementation
handoff` comment is read back, and the post-push proof passes, including the
Update-mode run of submit-draft-pr when "Evidence records" requires it.
Declare `blocked` on any stop the skill names, with its remainder.
