# Triage a merge conflict

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/standards/conflict-triage.md` and follow it for pull request
#$INPUTS.pull_request, which conflicts with its base. The workflow has checked
out the pull request's head branch. Carry out its plan, investigate, judge and
apply roles yourself, in its order.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

A comma-separated list of preserved candidate SHAs is available in `$INPUTS.local_candidate`
(empty when none was archived). This local ref has not been published. The
PR's exact remote head is still the first parent you must use. Inspect every
local candidate before resolving: compare the candidate's issue-specific
changes, separating its old base merge from issue work, and incorporate those
fixes or demonstrate they already exist in the resolved tree. If you cannot
reconcile it, report the exact stopping reason and do not push.

If candidates were supplied, add a `localCandidateReconciliation` array to the
same state file after verifying the resolved commit. Give each candidate a
record containing `candidate`
(the exact supplied SHA), `merge` (the resolved commit SHA), `disposition`
(`incorporated` or `already-covered`), and nonempty `evidence` citing the
changes and checks that demonstrate the reconciliation. This record never
replaces normal merge provenance, Packwiz, or the pinned quality gate.

After committing the resolved candidate, replace the standard's raw push
command with this wrapper, using the same triage state file. It runs the
native provenance and readback checks, but binds the actual push operation
and any retry to the validated commit and current protected base:

```text
ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/triage-publish.mjs" "$INPUTS.dod_guard" "$INPUTS.repository" \
  "$INPUTS.pull_request" "$INPUTS.issue" "<same state file>" "$INPUTS.local_candidate"
```

Do not run the standard push separately. If Packwiz changes the committed
bytes, refresh and finish the candidate under the standard before retrying.

Declare `advanced` once the resolved head is pushed and read back; the next
iteration resubmits it in Update mode. Declare `blocked` on the verification
stop or any other stop the standard names.
