# Implement one spec issue

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Issue: #$INPUTS.issue in $INPUTS.repository, on branch `$INPUTS.branch`,
which the workflow has checked out. When the branch already has commits, an
earlier run of this stage pushed them, so go on from them.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

## What you build

Refinement settled the design and left the implementation to you. Read the
issue body and its comments with
`gh issue view $INPUTS.issue --repo $INPUTS.repository --comments`, then the
repository's instructions (`AGENTS.md`, `CLAUDE.md`). The body's
`## Acceptance criteria` checklist is what this build delivers: every
checkbox in it, in full. The `## Examples`, `## Design decisions` and
`## Out of scope` sections say what each criterion means, and you decide the
files, the code and the tests.

The quote under `## Request` and each example's `Source:` line are the
owner's own words. A criterion counts as delivered only when the result
matches the owner's words, as the stage rules say under "The owner's words
are the standard". The refinement session chose some values that the owner
did not state, such as a size or a share of brightness. Treat each of those
values as a starting point. If the result meets the value, but a player
still would not describe what they see in the owner's words, change the
value until a player would, and say so in `summary`.
 Refinement wrote no step-by-step plan for this
issue, and you do not write one either.

- A criterion labeled `E1`, `E2` and so on matches the example of the same
  name, which is behavior a player or user observes. Add a test that fails
  without your change and passes with it, wherever the repository has tests
  for that kind of behavior.
- A `Keeps:` criterion is behavior that must still work, so make sure an
  existing test covers it, or add one. A `Keeps:` criterion whose whole claim
  is about something on GitHub, such as a comment that must stay in place,
  has no behavior of the code for a test to cover, so add no test for it:
  the submit step reads that state from GitHub and ticks the line.
- When the issue changes or removes behavior that an existing test expects,
  that test is out of date. Rewrite it to state what the issue asks for, or
  delete it when the issue removes the behavior, and name each such test in
  `summary` with the issue's words that make it wrong. Leave every other
  existing test as it is, and never weaken one so that your change passes.
- A `Measured:` criterion names a command and a bound. Run the command
  before and after your change, and keep the bound exactly as the issue
  states it. When the result is one that only the merged code can show in
  normal use, such as "the next daily review over an evening with several
  working runs shows no pick timeouts", no command at your commit prints it.
  Leave that line alone and name it in `summary`: the step that opens the
  pull request moves it to a follow-up issue, word for word, without asking,
  so that line alone never makes you report `blocked`.
- Any other criterion, such as a chore's, says how a maintainer checks it.
  Make that check pass.

Change only what the criteria need. Leave alone what `## Out of scope`
names and code the issue does not touch.

When the issue's newest render check comment starts with
`<!-- pbi-render held -->`, the branch passed its tests, but frames of the
rendered game did not show the examples that the comment names as missing.
The comment says what the frames showed instead and names the folder that
holds them, and you can inspect those frames with view_image. Those examples
are what this build must deliver now. Find why the change does not reach
the screen, for example a node the scene never adds or a value that is
never read, and fix that. Passing tests alone do not deliver an example.
After you finish, the render check runs again on the branch.

## Finish

When an Archon Home criterion needs the controlled live branch probe, run it
yourself after committing the change, while this build still owns its slot.
Do not start a second run in this Archon home or ask the owner to run it.

```bash
pack="$PWD/workflows/dod-guard"
scratch="$ARTIFACTS_DIR/branch-probe"
mkdir -p "$scratch"
node "$pack/archon-pbi-build-work/scripts/live-probe.mjs" run --pack="$pack" --scratch="$scratch" > "$scratch/evidence.json"
```

Record the two run IDs, branch revision and results from that file. This
controlled smoke test does not prove a different workflow's criteria.

Return verification evidence in the summary. Do not post an implementation
handoff or step plan on this spec issue. Those headings switch the workflow
to a different build path. Preserve existing issue text and comments.

Run the repository's pre-pull-request gates as its instructions name them
(its build, its test tiers and its format or lint checks), and fix what
they find in your change. Commit your work on `$INPUTS.branch` in small
commits whose messages say what each one does and end with `(#$INPUTS.issue)`.
Do not push, switch branches or open a pull request. After you finish, the
workflow checks the branch and pushes it, and then its next stage,
submit-draft-pr, opens the draft pull request.

When the branch already delivers every criterion, commit nothing more and
say so in your summary.

Your final output has an `outcome` field, which is `advanced` or `blocked`,
and the `summary`, `blocked`, `unblocks_when` and `question` fields. Report
`advanced` once every criterion is delivered, the gates pass at your last
commit and the tree is clean. In `summary`, name for each criterion the test
or the command output that shows it holds, because submit-draft-pr uses
those as its evidence. Report `blocked` when a criterion cannot be met as
the issue states it, or when the default branch already delivers all of
them so nothing is left to build. Commit the work you finished first, put
the reason in `blocked`, and put any question that only the repository's
owner can answer in `question`.
