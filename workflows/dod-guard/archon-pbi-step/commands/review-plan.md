# Plan the review questions

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Then read
`$INPUTS.dod_guard/agents/read-standard.md` and follow it: you are the review planner.
Read "### Plan" in `$INPUTS.dod_guard/skills/review-pr/SKILL.md` and follow it.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read every dod-guard
skill, agent, standard and script from there.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Your brief is the file `brief.json` in `$INPUTS.dir`. It names the pull
request, its base and head, the slots file, the diff, the violations file, the
PBI and its sub-issues, and the governing instruction files. Read each one.

This workflow runs no investigators. Each question is assigned to a lens
judge. That judge answers it from the checkout, using read-only Git where it
helps, and cites the single line that settles the answer. So write each
question for that judge, and list in `files` the files where the judge
should start.

Facts about Git history, such as the merge base or which commits exist,
don't appear on any line of the checkout, so the judge would have nothing to
cite for them. When `gitFacts.path` is present in the brief, it names a file
of Git facts that review prep wrote: the merge base, the commits, each
changed file's size and line count at the merge base, at head and at each
commit the PBI names, and which of those commits are ancestors of head. Read
that file. When a question's answer is one of those facts, list the file's
path in the question's `files`, so the judge can cite the line that states
the fact.

Write the plan as the JSON array that the "### Plan" section describes, and
save it to `plan.json` in `$INPUTS.dir`. Write no other file, and edit
nothing in the checkout. The workflow checks the plan's shape before any
judge runs.

When the file is saved, declare `written`. If no plan can cover the slots,
declare `blocked` and say why.
