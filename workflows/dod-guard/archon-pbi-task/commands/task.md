# Implement one task

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
the agent definition `$INPUTS.agent` in `$INPUTS.dod_guard/agents/` (its `.md` file)
and follow it: you are that worker, and this brief is its stage brief.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Follow the step plan in `$INPUTS.plan`, task `$INPUTS.task`, on branch
`$INPUTS.branch`. Run every validation command in the plan and keep its final
output.

Earlier attempts at this task, empty on the first: $INPUTS.failures

When that record is not empty, read it first and close the gap it names. When
it names paths the plan does not own, undo only your own edits there.

Leave your changes in the working tree and do not commit: once you declare,
the workflow commits the files the plan's `File:` lines name, and an attempt
that changed any other path fails.

Declare `outcome` `done` with every validation's final result in `summary`.
Declare `failed` with the exact failing command and its output, or the exact
gap that stops the plan, and every file you touched.

Declare `plan-defect` when the plan itself cannot be carried out as written,
so a stronger model would fail the same way: the change has to create, move
or edit files its `File:` lines leave out (both sides of a rename count), or
a step contradicts the code. Undo your edits first. In `summary`, name every
file the plan leaves out, or the step and the code that contradicts it, and
say why the change needs it. The workflow then sends the plan back to
refinement instead of retrying.
