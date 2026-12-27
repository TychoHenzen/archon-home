# Start a ticket

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/skills/next-ticket/SKILL.md` and follow its sections up to
"Implement" for issue #$INPUTS.issue: "Checkout and safety", "Project and
ticket", "Readiness" and "Prepare and start", with "Resume" and "Adopt" when
they apply. Stop before "Implement". Later nodes run each task in its own
session and then finish the ticket.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Before requiring step plans, check for a spec issue misclassified by a
verification-only comment. If the run's direction identifies the authenticated
account's own comment and it contains no structured handoff records, correct
only that heading to "## Build verification", preserve all evidence, and
re-read the issue before routing. Never alter another author's comment or
discard real handoff data.

Declare one outcome:

- `ready`: the start-state check passed, and either a task needs
  implementing or no pushed `## Implementation handoff` names the branch's
  current head. `branch` is the issue branch you are on. `tasks` lists every
  task to implement, in the order the step plans give, as its task id and the
  numeric id of its accepted `## Step plan: <task-id>` comment. Under "Adopt",
  leave out each task its validation commands show delivered, and name those
  tasks and their commits in `summary`. When every task is delivered but the
  handoff names an older head (the branch was updated from its base, or a
  push moved it), `tasks` is empty: the finish stage then proves the branch
  at its head and pushes the handoff for it.
  When the direction says the pushed handoff no longer matches the issue,
  that handoff is stale even though it names the head: "Resume" treats the
  branch as `resumable`, not `live-handoff`. Switch to the branch as
  "Resume" says and declare `ready` with every delivered task left out, so
  the finish stage rebuilds the handoff.
- `step-plan-missing`: the stop that "Readiness" names. Change nothing, and
  name the task in `summary`.
- `advanced`: nothing is left to do, because "Resume" found `live-handoff`:
  a pushed handoff names the branch's current head, and the direction does
  not call it stale.
- `blocked`: any other stop, with its code.

`tasks` is an empty array unless the outcome is `ready`, and `branch` is
empty when no branch exists.
