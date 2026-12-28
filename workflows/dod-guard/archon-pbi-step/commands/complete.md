# Complete the pull request

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/skills/complete-pr/SKILL.md` and follow it for pull request
#$INPUTS.pull_request. Its guarded merge is the acceptance boundary dod-guard's
goal-sdlc authorizes: run it without asking. The workflow has checked out the pull
request's head branch.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Declare `advanced` once the merge, the issue state, the branch deletion and the
Project readback are confirmed.

A `branch_synced` stop is yours to finish in this session, as "Bounded branch
synchronization" says. The synced merge commit is the pushed head for
fix-pr-review's "Rebind the handoff": carry out its steps 1 to 4 at that head
(observe every acceptance-matrix row again there, and change no task's
`commit`), then run the helper again with `--pushed-head <synced head>` and
complete the merge.

A stop that leaves the root in a state another stage handles is not a block:
declare `advanced` with the stop code first in `summary`, and the next
iteration routes it. `$PACK_DIR/archon-pbi-step/commands/assess.md` lists
those states and their stages, such as a merge conflict, a failed required
check, or a head that no handoff names. Declare `blocked` only on a stop that
no stage in that list handles.
