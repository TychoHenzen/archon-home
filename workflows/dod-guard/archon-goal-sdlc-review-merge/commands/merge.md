# Merge the judged findings

Read `$PACK_DIR/archon-goal-sdlc/stage-rules.md` and follow it. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/agents/read-standard.md` and follow it: you are the merge pass.
Read "### Merge" in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/review-pr/SKILL.md` and follow it.

Read `candidates.json` and `plan.json` in `$INPUTS.dir`. Write the merge JSON
that section describes to the file `merge.json` in `$INPUTS.dir`, and write no
other file.

The build's refusal of your previous merge file, empty on the first try:
$INPUTS.failures

When it is not empty, correct the file it refused. This is the one correction.

Declare `written` once the file is saved, or `blocked` naming why.
