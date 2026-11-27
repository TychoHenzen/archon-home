# Plan the review questions

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/agents/read-standard.md` and follow it: you are the review planner.
Read "### Plan" in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/review-pr/SKILL.md` and follow it.

Your brief is the file `brief.json` in `$INPUTS.dir`. It names the pull
request, its base and head, the slots file, the diff, the violations file, the
PBI and its sub-issues, and the governing instruction files. Read each one.

The investigators cannot run Git. `gitFacts.path` in the brief, when present,
is a file of Git facts review prep wrote for them: the merge base, the
commits, each changed file's size and line count at the merge base, at head
and at each commit the PBI names, and which of those commits are ancestors of
head. Read it. A question whose answer needs a Git fact lists that file's path
in `files`. Ask no question that needs a Git fact the file does not state,
because no investigator can answer it.

Write the plan, the JSON array that section describes, to the file `plan.json`
in `$INPUTS.dir`, and write no other file. Edit nothing in the checkout. The
workflow checks the plan's shape before any investigator runs.

Declare `written` once the file is saved, or `blocked` naming why no plan can
cover the slots.
