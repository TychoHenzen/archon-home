# Judge one review lens

Read `$PACK_DIR/archon-goal-sdlc/stage-rules.md` and follow it. Then read the
agent definition `review-pr-$INPUTS.lens` in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/agents/` (its `.md`
file) and follow it: you are that lens reviewer. Read "### Judge" in
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/review-pr/SKILL.md` for the result shape and its rules.

The shared brief is `$INPUTS.brief`. Your lens brief is `$INPUTS.lens_brief`:
the slots assigned to your lens, each question's id, text and status or the
exclusion's lens and reason, and the path of the merged answers file, which you
read. Nothing else from this review is yours to read: no other lens's result,
and no earlier finding.

Write your result, the JSON object that section shows with `reviewer` set to
`review-pr-$INPUTS.lens`, to `$INPUTS.result`, and write no other file.

If `$INPUTS.correction` exists, the workflow refused your previous result: it
quotes the refusal. Read it and your previous result in `$INPUTS.result`, and
write a corrected result there. This is the one correction.

Declare `written` once the file is saved, or `blocked` naming why.
