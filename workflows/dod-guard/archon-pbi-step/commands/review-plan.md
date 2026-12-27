# Plan the review questions

Use the review-files reader. Read the `stage_rules` and `role` scopes and
the "### Plan" section of `skill`. The latter two files come from the
dod-guard version pinned at `$INPUTS.dod_guard` when this run started.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Read `brief`. It names the pull
request, its base and head, the slots file, the diff, the violations file, the
PBI and its sub-issues, and the governing instruction files. Read those via
`slots`, `diff`, `violations`, `pbi`, `sub_issues`, and, when present,
`agents` and `claude`.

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
that file via `facts`. When a question's answer is one of those facts, list the file's
path in the question's `files`, so the judge can cite the line that states
the fact.

Assign each scanner id to a question on its exact file slot in `violations`.
A generated file and its source occupy different slots. Check the mapping
before returning the plan.

Return the JSON array described in "### Plan" as a JSON string in `payload`
with outcome `written`. The workflow saves and checks it before any judge
runs. If no plan can cover the slots, return `blocked`, an empty payload,
and why in `summary`. Do not write files.
