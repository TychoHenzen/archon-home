# Submit the draft pull request

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/submit-draft-pr/SKILL.md` and follow it for issue
#$INPUTS.issue. The workflow has checked out the issue branch at its remote
head. When a pull request with that head already exists, run Update mode.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Declare `advanced` once the draft exists, its convergence holds, and the
`## Preflight checkpoint` is read back at the head. On the ordinary path,
which has no checkpoint, declare `advanced` once the draft's body reads back
with `- Handoff: none, ordinary path` under `## Convergence` and every
criterion of the issue's `## Acceptance criteria` that the evidence proves,
checked. On a spec issue built test first, criterion `E<n>` has its evidence
in the branch commit whose trailer reads `Example: E<n>`
(`git log --format="%h %(trailers:key=Example,valueonly)"`): the workflow
made it only once that example's tests and every CI gate passed. Declare
`blocked` on any stop the skill names.
