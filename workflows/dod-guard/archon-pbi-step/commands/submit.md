# Submit the draft pull request

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`. Then read
`$INPUTS.dod_guard/skills/submit-draft-pr/SKILL.md` and follow it for issue
#$INPUTS.issue. The workflow has checked out the issue branch at its remote
head. Use Update mode only for an existing draft. For an existing ready PR,
leave it unchanged and report its matching head and missing evidence for
assessment. Never create a second PR.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Declare `advanced` once the draft exists, its convergence holds, and you
have read its `## Preflight checkpoint` back at the branch's head. The
ordinary path has no checkpoint. On it, declare `advanced` once you have
read the draft's body back and found `- Handoff: none, ordinary path` under
`## Convergence`, and you have checked in it every criterion of the issue's
`## Acceptance criteria` that the evidence proves. On a spec issue built
test first, criterion `E<n>` has its evidence in the branch commit whose
trailer reads `Example: E<n>`
(`git log --format="%h %(trailers:key=Example,valueonly)"`): the workflow
made that commit only after the tester declared the example covered, or
after the example reached the build's limit of three passing cases (its
subject then starts `Close E<n> at the cycle limit`), and in both cases
every test case for that example had passed and every CI gate was green.
A commit that closes an example at the cycle limit only tells you that
three cases passed. The tester never said that those cases cover the
example. For such an example, read the example and the tests tagged with
the example's id, and check the criterion only when you can name a test for
each statement the example makes. Otherwise leave the criterion unchecked
and name it in `summary`. Before you check any `E<n>` criterion, read the
owner's words on that example's `Source:` line. Check the criterion only
when the evidence shows that the result matches the owner's words, as the
stage rules say under "The owner's words are the standard". A test that
only checks a value behind a look, such as a mesh's size, does not show
that the look is right.
When the commit's subject starts `Build E<n> for the render check`
instead, the tester found that only a rendered frame of the game can show
that example, so the implementer built it with no test and every CI gate
green. Its evidence is that commit together with the render check's comment
on the issue, which starts with `<!-- pbi-render passed -->`, and you name
both. A
spec issue built by the plain build has no such trailers. For each of its
criteria, run at the head commit the test or the check that the criterion
names or that exercises it, and name the test or give the output as its
evidence. For a `Keeps:` criterion about what the code does, the evidence is
a passing test at the branch's head commit that exercises that behavior, and
you name the test. For a `Measured:` criterion, run the command on its line at
the head commit. Its output is the evidence and must fall within the bound the
line states, and you give the value. When you cannot prove a criterion, leave
it unchecked and name it in `summary`, so the review finds it. The one
exception is a `Measured:` line whose result only the merged code can show:
move that line to a follow-up issue, as the last section of this command
says, instead of leaving it unchecked, because the merge check refuses a pull
request with any unchecked line.

A `Keeps:` criterion whose whole claim is about something on GitHub, such as a
comment that must stay in place, has no test to run, so it is not left
unchecked for that. On the ordinary path and after a plain build alike, its
evidence is a read of that state from GitHub while the branch's head is the
commit you submit, and the draft names what you read and what it held. Read the
issue's comments against its own `Keeps:` lines:

```
ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/github-keeps.mjs" prove --repository=$INPUTS.repository --issue=$INPUTS.issue --repo="$(pwd)"
```

It prints each `Keeps:` line of the issue with a `how`. A line with
`how: "read-back"` is about a comment that must stay on the issue, and the
read proves it only when its `proved` is `true`. Check that line in the
draft's `## Acceptance criteria`, and copy its `evidence` sentence into the
draft's verification lines, so the draft names the comment that was read and
what it held and the merge step finds no unchecked line. When `proved` is
`false`, leave the line unchecked and name it and its `reason` in `summary`.
A line with `how: "test"` needs its passing test as above, except one whose
whole claim is another state on GitHub, such as a label or the issue's state:
read that with `gh issue view $INPUTS.issue --repo $INPUTS.repository --json
labels,state`, check the line only when what you read shows what the line
says, and name what you read. Never check a `Keeps:` line without one of the
two kinds of evidence.

The base branch may have moved since the handoff was written, which leaves
the issue branch behind it. A moved base does not stop you at this stage.
Never merge the base into the branch here, because the merge makes a new
head that none of the handoff's evidence names, and the handoff then has to
be built again from the start. Write the draft and its checkpoint at the
head the workflow checked out, and record the base as you read it now. The
merge stage runs `complete-pr`, which brings the branch up to date with the
base and rebinds the handoff to the head that update makes. So where the
skill's step 5 of "Early preflight checkpoint" says to route a branch
synchronization through `complete-pr`, the queue's own merge stage is that
route, and you declare `advanced`. This applies when the base merges
cleanly. To find out without merging, run
`git merge-tree --write-tree origin/<base> HEAD`, which changes nothing and
exits 0 when there is no conflict. When the branch conflicts with its base,
follow the skill.

Do not wait for the required checks to finish. Once each required context
has a run at the head, record a run that is still queued or in progress as a
`pending` row and go on: complete-pr refreshes pending rows bound to the head
before it merges, and the merge stage waits for those checks without a
session. When a required context has no run at the head yet, wait for it to
appear in one Bash call that reads `gh pr checks <number> --required` every
20 seconds for at most 8 minutes, and give that call a timeout of 600000 ms so
the tool does not cut it off at its 2-minute default. Then go on with what
that call read.

Declare `blocked` on any other stop the skill names.

## A `Measured:` line only the merged code can show

A result that only the merged code can show once it runs in normal use, such
as "The next daily review over an evening with several working runs shows no
pick timeouts.", has no command that prints it at the head commit. Its line
would hold the pull request at the merge check on every tick until the owner
answered, as it held issue #89's pull request #108. When you reach one, move
it to a follow-up issue, word for word, and do not ask the owner.

Before moving a measurement, confirm that the follow-up worker supports
its exact read command in `archon-pbi-follow-up-queue/scripts/execute.mjs`.
If unsupported, keep the line and report the missing measurement capability.
Never substitute a weaker check.

Move a line only when its result needs the merged code running over time or
in real use. When the line's command runs at the head commit and prints a
value outside the bound, the criterion has failed: leave it unchecked, name it
in `summary`, and never move it. A look is never a `Measured:` line, so it is
never moved. When you cannot tell, run the command and judge by its output.

1. Find the command that prints the result when run from the repository's
   root on the default branch, as the line names it, or as the issue's
   request names it, or as #121 names the daily review's collect command.
2. Write a JSON file, `$ARTIFACTS_DIR/pbi/follow-up.json`, with three
   strings: `what` (what is measured, in a few words), `command` (the one
   command, with no backtick in it) and `words` (the bound as the line
   states it, on one line, word for word, with no backtick in it). When the
   line has no command, `words` is the line's text after `Measured:`. When it
   names its command, `words` is the text after the command's closing
   backtick and colon. Either way `words` is all of the line's bound: the
   script takes a line off a checklist only then, so a shorter bound is
   refused and the owner's bound is never cut.
3. Run this before you write the pull request body. It files the follow-up
   on the Project in Backlog as an issue that changes no code and that no
   queue refines or builds, takes the line off the issue's checklist, adds
   the follow-up to the issue's `## Out of scope`, and posts a comment on the
   issue that names the follow-up:

   ```
   ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/result-follow-up-file.mjs" move --repository=$INPUTS.repository --issue=$INPUTS.issue --spec="$ARTIFACTS_DIR/pbi/follow-up.json"
   ```

   When the pull request already exists, add `--pull=<its number>`, so that
   the line leaves its checklist too. When the script stops with an error
   after it filed the follow-up, run it again with the same arguments: it
   finds the follow-up it filed and finishes, and files no second one.
4. Read the issue's and the pull request's `## Acceptance criteria` back.
   They must list the same criteria. Check each remaining one as above, and
   name the follow-up and the line you moved in `summary`.

When the script refuses the words, as it does for a backtick, for more than
one line, or for words that are only part of the line's bound, leave the line
unchecked and name it in `summary`.
