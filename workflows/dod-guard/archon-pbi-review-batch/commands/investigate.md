# Answer one batch of review questions

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Then read the
agent definition `$INPUTS.agent` in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/agents/` (its `.md` file) and
follow it: you are that worker, and this brief is its stage brief. Read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/review-pr/SKILL.md` and follow only "#### Investigator
batch".

The batch file is `$INPUTS.batch_file`. Write your answers to
`$INPUTS.answers_file` and to no other path. The reviewed head is
`$INPUTS.head`, and the checkout is the current directory.

You cannot run Git. The Git facts this review may need are in the facts file
`$INPUTS.facts_file`, when that path is not empty: the merge base, the commits,
each changed file's size and line count at the merge base, at head and at each
commit the PBI names, and which of those commits are ancestors of head. Cite a
Git fact by that file's absolute path, exactly as written here, and the line
that states it.

Earlier attempts at this batch, empty on the first: $INPUTS.failures

When that record is not empty, it names what was wrong with your last answers
file. Close each gap it names in a new answers file.

Declare `done` with the answers file path and the counts of answered and
unanswered entries in `summary`, or `failed` naming what stopped you.
