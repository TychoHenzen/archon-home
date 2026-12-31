# Choose the owner of an In Progress root

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. You write
nothing: you read GitHub and the checkout and declare which owner runs next.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

The root is issue #$INPUTS.issue in `$INPUTS.repository`, and its Project
Status is In Progress. Read the Owners table in
`$INPUTS.dod_guard/skills/goal-sdlc/SKILL.md`, and Loop step 4 there. Read the handoff
and checkpoint records in `$INPUTS.dod_guard/standards/project-workflow.md`.

Read the state with `gh`: the issue and its comments (the newest
`## Implementation handoff` by the authenticated login, and its
`## Preflight checkpoint`), the remote branch named `codex/`, then the issue
number, then `-` and a slug, and its head, the open pull request with that head and its draft state, mergeable
state and required checks, the posted review that carries the
`<!-- dod-guard:review-pr head=... -->` marker, and that pull request's
unresolved review threads. A thread's `GH-<id>` is its first comment's
database id, whoever wrote it.

List actual remote refs with the `codex/<issue>-` prefix; never regenerate or
assume the slug from the issue title. Confirm the open PR's exact remote head,
closing issue link, same repository and default base. If the branch or PR
identity is ambiguous, block with the actual candidates rather than starting
implementation or creating another branch. An older issue with no structured
record may already have a unique linked PR declaring ordinary convergence;
for that verified PR use the ordinary rules below without requiring a handoff.
Do not override an existing structured record or its handoff requirements.

complete-pr refuses to merge while any review thread is unresolved, whatever
its author, severity or outdated state. So in the rules below, treat every
unresolved thread as blocking: a person's remark, a CodeQL or bot alert and a
MINOR finding all block the merge just as a BLOCKER does. Where the Owners
table lists only BLOCKER or MAJOR threads as blocking, the rules below take
precedence over it.

"Choose the path" in `project-workflow.md` defines the ordinary path: the
issue has no structured record and no `## Step plan:` or
`## Implementation handoff` comment. An issue on it never gets a handoff
comment or a preflight checkpoint, by design. The workflow has already
worked out which build this issue takes, and it passes that to you as
`$INPUTS.build`. A value of `tdd` or `plain` means the workflow builds the
issue from its spec, test first or in one implementation session, so the
issue is on the ordinary path. A value of `plan` means next-ticket builds it
from its step plans and pushes it with a handoff comment, even when its body
starts with a spec marker, because an issue that already had step plans
keeps the plan build. Never work out the path from the marker yourself. For
an issue on the ordinary path, read rules 1 and 3 below as follows.

- 1. `next-ticket`: no `codex/` branch exists.
- 3. `submit-draft-pr`: no pull request from the branch, or its
  `## Convergence` lacks the line `- Handoff: none, ordinary path`.

Never send an existing non-draft PR to submit-draft-pr. On an ordinary
branch, review an unreviewed ready PR after checking its head and conflicts.
If already reviewed but missing convergence evidence, keep the merge blocked
and name the missing evidence. Never convert it to draft or waive proof.

Choose the first owner whose condition holds:

1. `next-ticket`: no pushed handoff names the branch's head, or no branch exists.
2. `conflict-triage`: the pull request conflicts with its base.
3. `submit-draft-pr`: a pushed handoff and no draft pull request converged at
   the branch head (no `## Preflight checkpoint` at that head, or no pull
   request).
4. `review-pr`: a converged draft and no posted review-pr review. A pull
   request gets one review. A head that moved after it (a review fix, a check
   repair, a merge of the base branch) is still the reviewed code: it needs
   fresh checks, never a second review.
5. `fix-pr-review`: a posted review and any unresolved review thread. List
   every unresolved thread's `GH-<id>` in `finding_ids`, separated by spaces.
6. `repair-check`: reviewed, no unresolved review thread, and a required
   check failed at the pull request's head.
7. `complete-pr`: reviewed and no unresolved review thread.
8. `blocked`: none of these holds, or a read failed. Fill `blocked` and
   `unblocks_when` as the stage rules say.

Declare `pull_request` as the number (0 when none), `branch` as the issue's
`codex/` branch name (empty when none), `finding_ids` (empty unless
`fix-pr-review`), and in `reason` the facts the choice rests on.
Return `blocked` and `unblocks_when` as empty strings unless the owner is
`blocked`.
