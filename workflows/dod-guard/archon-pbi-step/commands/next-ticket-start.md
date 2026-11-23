# Start a ticket

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/next-ticket/SKILL.md` and follow its sections up to
"Implement" for issue #$INPUTS.issue: "Checkout and safety", "Project and
ticket", "Readiness" and "Prepare and start", with "Resume" and "Adopt" when
they apply. Stop before "Implement". Later nodes run each task in its own
session and then finish the ticket.

Declare one outcome:

- `ready`: the start-state check passed and at least one task needs
  implementing. `branch` is the issue branch you are on. `tasks` lists every
  task to implement, in the order the step plans give, as its task id and the
  numeric id of its accepted `## Step plan: <task-id>` comment. Under "Adopt",
  leave out each task its validation commands show delivered, and name those
  tasks and their commits in `summary`.
- `step-plan-missing`: the stop that "Readiness" names. Change nothing, and
  name the task in `summary`.
- `advanced`: nothing is left to implement, because "Resume" found
  `live-handoff` or every adopted task is already delivered.
- `blocked`: any other stop, with its code.

`tasks` is an empty array unless the outcome is `ready`, and `branch` is
empty when no branch exists.
