# Repair a failed required check

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
stage 6 of `$INPUTS.dod_guard/skills/quick-pbi/SKILL.md` and follow its
`required_check_failed` recovery for pull request #$INPUTS.pull_request of
issue #$INPUTS.issue. The workflow has checked out the pull request's head
branch. Use the sequence below for Update mode, and leave the next
complete-pr attempt to the workflow.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Read the failing job, fix its cause on this branch with a normal commit, and
publish it with the checked-head helper below, not raw git push. For Odd Assembly
run Packwiz refresh after the last source edit, commit pack.toml and index.toml
if changed, then let the helper verify the final committed bytes and push:

```text
ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/checked-head.mjs" push "$INPUTS.issue" "$INPUTS.repository"
```

Never weaken, skip or delete a test just to make the job pass. If a
test expects behavior that the issue changes or removes, the test is out of
date. Rewrite it to match what the issue asks for, or delete it if the issue
removes the behavior. In your summary, name the test and quote the part of
the issue that justifies the change. After a successful repair push, and only
when this exact pull request needs its evidence updated, run:

```text
ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/repair-draft.mjs" "$INPUTS.repository" "$INPUTS.pull_request" "$INPUTS.issue"
```

The helper verifies the existing open same-repository pull request at the
checked-out branch and exact pushed head. It leaves an existing draft alone,
or converts that ready pull request to a draft and verifies the result. If
verification fails, report `blocked`; do not update a different pull request,
create a replacement, or retry an uncertain conversion. Then follow "Update
mode" of `$INPUTS.dod_guard/skills/submit-draft-pr/SKILL.md` for the new head.
If Update mode fails after the conversion, leave the same pull request as a
draft and report the failed operation and observed state so the queue can retry
its update. Never mark it ready unless the repair and update succeeded. Run no
review.

That section has two paths, and the pull request's Convergence block says
which one this is. A structured pull request names an implementation
handoff: rebind the handoff and the Preflight checkpoint to the new head, and
read the checkpoint back. An ordinary-path pull request says
`Handoff: none, ordinary path`. It has no handoff and no checkpoint, so
create, rebind and read back neither: recheck its criteria at the new head and
update the body, as the section's last paragraph says. Until 2026-12-27 this
command asked every repair for a checkpoint, which an ordinary pull request
never has (archon-home #279).

Declare `advanced` once the new head is pushed and the pull request is
updated, and for a structured pull request once its checkpoint is read back
too. The next iteration waits for the head's checks through complete-pr.
Declare `blocked` when the cause is not fixable on this branch, naming the
failing job.
