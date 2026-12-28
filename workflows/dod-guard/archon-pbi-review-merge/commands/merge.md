# Merge the judged findings

Use the review-files reader. Read the `stage_rules` and `role` scopes and
the "### Merge" section of `skill`. The latter two files come from the
dod-guard version pinned at `$INPUTS.dod_guard` when this run started.
Read `candidates` and `plan`.

The build's refusal of your previous merge file, empty on the first try:
$INPUTS.failures

When it is not empty, correct the file it refused. This is the one correction.

Return the merge JSON described in "### Merge" as a JSON string in
`payload` with outcome `written`. The workflow saves and checks it. If you
cannot produce it, return `blocked`, an empty payload, and why in
`summary`. Do not write files.
