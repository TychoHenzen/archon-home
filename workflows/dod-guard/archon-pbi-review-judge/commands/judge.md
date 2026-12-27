# Judge one review lens

If `$INPUTS.correction` exists, read its validation message and correct your
previous response. Return the complete corrected reply for this lens only.
The workflow owns retries, validation and file writes. Do not write files.

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Then read the
agent definition `review-pr-$INPUTS.lens` in `$INPUTS.dod_guard/agents/` (its `.md`
file) and follow it: you are that lens reviewer. Read "### Judge" in
`$INPUTS.dod_guard/skills/review-pr/SKILL.md` for the result shape and its rules.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`. Never write a file into the
checkout: the workflow saves your reply itself, outside it.

The shared brief is `$INPUTS.brief`. Your lens brief is `$INPUTS.lens_brief`.
It lists the slots assigned to your lens, with each question's id, its text
and the files the planner named for it, or the exclusion's lens and reason.
Don't read anything else from this review, such as another lens's result or
an earlier finding.

## Answer your own questions

The agent definition and the skill describe investigators who answer the
questions before you judge. This workflow runs no investigators, so nobody
has answered your questions, and this section replaces what those two files
say about investigators' answers and about `unanswered` questions.

Answer each question yourself from the repository at the reviewed head,
which is checked out in the current directory. Start from the files the
question names, and read whatever else settles it: other files, the diff the
shared brief names, and read-only Git such as `git log`, `git show` and
`git diff`. You only read. Never change, stage or commit anything in the
checkout, and never switch branches.

Return one entry in `answers` per question id, or [] if none.
The workflow attaches the slot from the plan. For an answered question give
`status` "answered", `path`, `line` (one-based), `fact` and an empty `searched`.
Cite a real checkout line using a relative path, or a line of the absolute
gitFacts file for a Git fact. If Git history supplies extra evidence, include
it in the fact. For "unanswered", give the files and patterns in `searched`,
use empty path and fact and line 0, and report the gap as a FINDING.

Return the complete "### Judge" object as a JSON string in `result`, with
reviewer `review-pr-$INPUTS.lens`. Set outcome to `written` and summarize
the decision. If the review itself is blocked, explain why in `summary`,
return `blocked`, empty answers and an empty result.
