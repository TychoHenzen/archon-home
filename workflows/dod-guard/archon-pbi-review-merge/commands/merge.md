# Merge the judged findings

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Then read
`$INPUTS.dod_guard/agents/read-standard.md` and follow it: you are the merge pass.
Read "### Merge" in `$INPUTS.dod_guard/skills/review-pr/SKILL.md` and follow it.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read every dod-guard
skill, agent, standard and script from there.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Read `candidates.json` and `plan.json` in `$INPUTS.dir`. Write the merge JSON
that section describes to the file `merge.json` in `$INPUTS.dir`, and write no
other file.

The build's refusal of your previous merge file, empty on the first try:
$INPUTS.failures

When it is not empty, correct the file it refused. This is the one correction.

Declare `written` once the file is saved, or `blocked` naming why.
