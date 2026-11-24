# Choose the owner of an In Progress root

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. You write
nothing: you read GitHub and the checkout and declare which owner runs next.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

The root is issue #$INPUTS.issue in `$INPUTS.repository`, and its Project
Status is In Progress. Read the Owners table in
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/goal-sdlc/SKILL.md`, and Loop step 4 there. Read the handoff
and checkpoint records in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/standards/project-workflow.md`.

Read the state with `gh`: the issue and its comments (the newest
`## Implementation handoff` by the authenticated login, and its
`## Preflight checkpoint`), the remote branch named `codex/`, then the issue
number, then `-` and a slug, and its head, the open pull request with that head and its draft state, mergeable
state and required checks, the posted review that carries the
`<!-- dod-guard:review-pr head=... -->` marker, and that pull request's
unresolved review threads with their `GH-<id>` labels.

Choose the first owner whose condition holds:

1. `next-ticket`: no pushed handoff names the branch's head, or no branch exists.
2. `conflict-triage`: the pull request conflicts with its base.
3. `submit-draft-pr`: a pushed handoff and no draft pull request converged at
   the branch head (no `## Preflight checkpoint` at that head, or no pull
   request).
4. `review-pr`: a converged draft and no posted review-pr review, or a
   `## Conflict triage` record in the handoff whose merge SHA came after the
   posted review's head. The conflict-triage standard's "After a push" says
   the merge commit holds code no reviewer has seen, so it is reviewed again
   before complete-pr.
5. `fix-pr-review`: a posted review with an unresolved BLOCKER or MAJOR
   thread. List every such `GH-<id>` in `finding_ids`, separated by spaces.
6. `repair-check`: reviewed, nothing BLOCKER or MAJOR unresolved, and a
   required check failed at the pull request's head.
7. `complete-pr`: reviewed and nothing BLOCKER or MAJOR unresolved. MINOR
   never blocks.
8. `blocked`: none of these holds, or a read failed. Fill `blocked` and
   `unblocks_when` as the stage rules say.

Declare `pull_request` as the number (0 when none), `branch` as the issue's
`codex/` branch name (empty when none), `finding_ids` (empty unless
`fix-pr-review`), and in `reason` the facts the choice rests on.
