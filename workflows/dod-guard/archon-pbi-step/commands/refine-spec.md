# Write the spec for one root

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read every dod-guard
skill, agent, standard and script from there.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Issue: #$INPUTS.issue in $INPUTS.repository

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Why the queue sent it here: $INPUTS.reason

## What this stage decides

Refinement on this repository settles design only: what a player or user
will observe once the issue is done, and why. Whoever implements the issue
decides how to build it. So when you refine an issue, don't write a file
list, class or function names, tasks, step plans, or
`## Implementation notes` records. The only exception is a supersedes
record, which "Other open issues" and "Split a composite issue"
describe. Don't edit the repository either, and read code only to
learn what a player or user sees today.

That holds even when the direction asks for step plans, a file list or
tasks. Such a direction is out of date: write the acceptance lines it
describes, post no step plans, and say in your summary that you left them
out. One step-plan comment moves an issue off the spec path for good, and
then no queue builds it. That happened to write-off #65 on 2026-12-03.

Read the issue and its comments, the repository's instructions (`AGENTS.md`,
`CLAUDE.md`) and the design sources they or the issue name: design
documents, specifications, the game rules. Every example below rests on a
line from one of them, or from the issue itself.

## First, decide whether it is a chore

A chore changes nothing a player or user observes: tooling, docs,
dependencies, internal structure, or performance work whose only result is
a measurement such as a frame time. A chore has no examples, because the
test-first build starts every example with a test that must fail on
today's code, and no test of a chore can. In issue #30 of the write-off
repository, refinement wrote a frame-time chore as a spec, and the build
spent 37 test-first turns on it and left the frame slower. So a chore is
never built test first, and it has no examples: one implementation session
delivers its acceptance criteria.

When the body is already a spec, leave its kind as it is, unless the
direction says the issue is a chore, or none of its examples describes
behavior that today's code gets wrong. In either of those cases, treat the
issue as a chore.

## Other open issues

Another open issue may already ask for this change, replace it, or be
replaced by it. The queue takes the oldest issues first, so when the owner
opens a newer issue that changes direction, the older one usually reaches
this stage first. Only this check keeps the build queue from building the
design the owner moved away from.

Before you write the body, list the repository's other open issues:

```
ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/others.mjs" list --dir="$ARTIFACTS_DIR/pbi" --issue=$INPUTS.issue
```

The command above reads the snapshot that the route step took just before
this step, and prints one entry per open issue, oldest first. Each entry
gives the issue's number, its Project status, its title, and the gist of its
body. It says what delivery work has started on the issue, such as a
branch or a pull request (`started`, empty when there is none), and how many
sub-issues it has. It lists the issue's blockers (`blockedBy`) and the
issues marked as replacing it (`supersededBy`). It says whether the build
queue can pick the issue up next (`nextToBuild`), and why the queues hold it
back, if they do (`held`). Above the entries, `waitingOnThis` lists every
issue that already waits on the issue you are refining, directly or through
other issues. An issue is next to build when it is refined and no blocker
holds it up, other than its own sub-issues and the issues it was split
into. The build queue could then start it now, or as soon as the issues
ahead of it inside that group are merged.

If the script exits non-zero, list the issues with
`gh issue list --repo $INPUTS.repository --state open --limit 200 --json number,title`
instead, and read a candidate's status with
`gh issue view <number> --repo $INPUTS.repository --json projectItems`. That
list lacks the facts routes 2, 3 and 5 below depend on, so on it take only
routes 1 and 4.

Read the whole body of every issue whose title or gist touches what this
issue asks for, with `gh issue view <number> --repo $INPUTS.repository --json body`.
GitHub numbers issues in the order they are opened, so of two issues the one
with the higher number is the newer request, and it is the owner's later
word.

For each issue you read, take the first of these routes that fits. An issue
that is only related takes none. When this issue and another one both name
the same older issue in their supersedes records, the two are slices of one
split, as "Split a composite issue" describes. They quote the
same request, but neither is a duplicate of the other, so routes 1 to 4
never apply between them. Take route 5 when one needs the other's work
first, and no route otherwise. The same holds for an issue that this issue's
own supersedes record names: this issue delivers a part of it, so take no
route for it.

1. It asks for the same change. Close this issue as a duplicate, as the
   "Close instead of refining" section of
   `$INPUTS.dod_guard/skills/refine-backlog-item/SKILL.md`
   says.
2. It is newer and replaces this issue's design: it asks for different
   behavior from the same thing, or it removes or reworks what this issue
   would add. Close this issue as superseded, the way that section closes a
   duplicate and under the same conditions, but make the first line under
   the heading `Superseded by #<number>`, and quote the newer issue's
   sentence that replaces this one. That section forbids a close over a
   product judgment, and this close is not one: the owner made that judgment
   when they opened the newer issue. This route never applies when the
   newer issue's `blockedBy` names this issue, because that issue was
   written to build on this one.
3. It is older and this issue replaces its design. When its `supersededBy`
   already names another issue, name nothing and take no route for it: the
   list shows that other issue too, so compare this issue with that one
   instead. Otherwise, name it in this issue's supersedes record ("The body"
   says where) when all of these hold: it is in Backlog or Todo, its
   `started` is empty, and it has no sub-issues. The queues then hold the
   older issue, and the merge queue closes it once this issue is delivered.
   When any of those fails, name nothing and link this issue as blocked by
   the older one instead, so this issue changes what the older one delivers
   after it lands.
4. It already asks for part of what this issue asks for. Leave that part to
   it, and list the part under `## Out of scope` as owned by `#<number>`.
   When that issue is newer and asks for different behavior for the part,
   list the part as replaced by `#<number>`.
5. This issue needs what it delivers first. Link this issue as blocked by
   it.

To link a blocker, read the blocker's REST id with
`gh api repos/$INPUTS.repository/issues/<number> --jq .id`, then run
`gh api --method POST repos/$INPUTS.repository/issues/$INPUTS.issue/dependencies/blocked_by -F issue_id=<that id>`,
and read the list back with
`gh api repos/$INPUTS.repository/issues/$INPUTS.issue/dependencies/blocked_by --jq '.[].number'`.
Never link an issue that `waitingOnThis` lists, because the two would then
wait for each other for good.

When you link this issue as blocked by an issue whose `nextToBuild` is
false, stop refining it once the links are in place. Do not write or change
the body, and do not write questions for the owner. Report the outcome
`advanced`, and say in the summary which issue it now waits for. The step
after this one sees that blocker and leaves this issue where it is without
asking the owner anything, and the refine queue sends it back to you once
that blocker is next to build. The owner asked for this on 2026-12-05,
because a spec written while the work under it is still unrefined goes
stale before it is built, and its questions to the owner take up places in
the refine queue's limit that the work under it needs.

Name every route you took under `## Design decisions`, one line each, with
the issue's number and why, so the owner can overrule it by replying. When
you close this issue, name the route in the close comment instead. When the
body is already a spec, don't change `## Examples` for any route, because
"On a body that is already a spec" says when an example may change.

## Split a composite issue

A composite issue asks for two or more things that could each be delivered
alone. Built as one piece, its first thing waits for its last, one failed
check holds back all of it, and a reviewer has to judge unrelated changes
together. So split a composite issue into issues that each deliver one thing
and that together deliver everything the original asked for. The owner asked
for this on 2026-12-23. Until then only an issue labelled
`Effort 13 - Epic` was split, so size decided it and not what the issue holds.

### Decide whether it is composite

Decide this after "Other open issues", and only for an issue you are still
refining: one you close, or stop on because a blocker is not next to build, is
not split. First check in the code that the work is still missing, and leave
out any part that is already there. You may read code here to judge how much
work an outcome is. Then, before you write the body, write down each outcome the issue asks for as one sentence that says what
the player or user can then do or see, or for a chore, what is then true. The
issue is composite when two of those outcomes pass both of these tests:

- **Worth having alone.** If the other outcome were never built, the owner
  would still want this one, and it would work.
- **Safe to merge alone.** With only this outcome merged, everything a player
  or user has today still works, and nothing on the screen or in the code
  waits for a part that is not there yet.

An outcome that builds on another one can still pass. Ask of the first whether
the owner would want it if the second were never built, and of the second
whether it adds something the owner would notice once the first is there. Two
alternative ways to get the same result are one outcome.

Write-off #129 is composite. It asked that boxes show the value of the items
in them, and that a part show its part value and its scrap value when the
player aims at it. A player gains from the signs on the boxes even if the tool
panel never changes, so it is two issues.

The kinds below are not composite, and this list wins over the two tests:

- One behavior with several examples, or with its limits, errors and saved
  state. Those stay with the behavior they belong to. Several causes of one
  effect are one behavior when the same rule covers them, such as hunger and
  thirst that both drain health each night. A cause that needs a rule of its
  own, such as damage worked out from the weight and speed of what hits the
  player, is an outcome of its own.
- The same change made to several things, such as new art for breakers, valves
  and hatches, unless one of them needs work of a different kind.
- The layers, tests, wiring, docs or cleanup of one change. A slice that
  only makes sense once another one lands is a step, not an outcome.
- A combined housekeeping issue, whose title starts with `Housekeeping:`. The
  owner asked on 2026-12-04 for small corrections to be delivered together.
- An issue whose outcomes are each so small that refining and reviewing an
  issue of its own would take more work than building it, such as two one-line
  fixes in one file.

When you cannot tell, keep the issue whole.

An issue that is more than one pull request can deliver is split too, even
when it is one of the kinds above. That is every issue labelled
`Effort 13 - Epic`, which no queue builds until you split it and which the
step after this one does not move to Todo, and every issue you would give
that label.

When the body is already a spec, an earlier pass made this decision. Make it
again only when the issue is in Backlog and the owner's answers or replies
changed what it asks for, or when it is more than one pull request can
deliver. Judge it by its own goal, examples and acceptance lines, never by its
`## Request`: a slice quotes the whole request of the issue it was split from,
and its sibling issues deliver the rest.

When a question for the owner decides what the slices are, don't split yet.
Refine the issue whole with that question in it, and split it on the pass that
brings the answer.

### Cut it so that nothing breaks

- Cut by outcome, never by layer. Each slice is something a player or user can
  see working, or for a chore, something a maintainer can check, and it is
  small enough for one pull request. Two to five slices; group the closest
  outcomes when there are more. When five slices are still too few for each to
  fit one pull request, give the ones that do not fit the `Effort 13 - Epic`
  label, and refinement splits each of them again when its turn comes.
- Each slice leaves the default branch working once it is merged, with the
  later slices not built yet. A slice adds no button, setting or file that does
  nothing until a later slice lands, and it removes nothing that a later slice
  still has to replace. When something old is replaced, one slice adds the new
  thing, moves everything over and removes the old one.
- Work that several slices need goes in the first slice that uses it, together
  with the outcome that uses it. The others name that slice in `needs`. Never
  make a slice of groundwork alone.
- A slice names in `needs` only the slices whose result it uses, so
  the rest can be built in any order.
- Behavior that must keep working goes, as a `Keeps:` line, in every slice
  that could break it. When a later slice changes what an earlier one builds,
  the later one keeps the earlier one's result as a `Keeps:` line.
- Every other result goes to exactly one slice, as the request states it.
  Splitting never loosens a number, a bound or a behavior.
- Decide who shows that the parts work together. When the original asks for
  something that only the parts together give, the last slice needs all the
  others, directly or through one another, and one of its own examples goes
  through the whole of it, so a build has to prove it. When the original is a
  spec with no such example, write one for that slice. Name that slice and its
  acceptance line as `whole` in the plan. When no result needs the parts
  together, say why instead.

### File the slices

A script files the issues, because an earlier split done by hand could stop
halfway and leave the original held for good with some of its work never
filed. Don't create a slice, link it, or post the split comment yourself.

1. Print the issue's body with line numbers:

   ```
   ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/slices.mjs" lines --repository=$INPUTS.repository --issue=$INPUTS.issue
   ```

   A line that asks for nothing by itself, such as a heading, has no number. In
   a spec, neither has its `## Request`, because the spec's own sections say
   what is asked for.

2. Write each slice's body to a file of its own in
   `$ARTIFACTS_DIR/pbi/split/`, in the shape that "The body" below gives, but
   without `## Request` and without `## Implementation notes`: the script adds
   both. Every rule for a spec's body holds for a slice's. When the original
   is already a spec, copy its examples and acceptance lines word for word,
   with their ids, and carry over the design decisions, the open questions and
   the out-of-scope lines that belong to the slice, cutting a decision that
   covers several slices to the part this one needs. A question the owner
   already answered, on the original or in a comment on it, becomes a design
   decision, so the owner is not asked twice. Under `## Out of scope`, say
   what the sibling slices deliver, by their titles.
3. Write the plan beside them, as `$ARTIFACTS_DIR/pbi/split/plan.json`:

   ```json
   {
     "slices": [
       {
         "key": "boxes",
         "title": "Each box shows what its contents would sell for",
         "file": "boxes.md",
         "labels": ["<one priority>", "<one effort below 13>", "<a standard label>"],
         "gives": "The player reads on each box's sign what sorting has earned.",
         "lines": "3, 8-10",
         "needs": []
       },
       {
         "key": "parts",
         "title": "The tool panel shows a part's part value and scrap value",
         "file": "parts.md",
         "labels": ["<one priority>", "<one effort below 13>", "<a standard label>"],
         "gives": "The player can weigh selling a part whole against breaking it for scrap.",
         "lines": "4, 8-10",
         "needs": ["boxes"]
       }
     ],
     "context": "1-2",
     "dropped": [],
     "whole": { "none": "Each value is read in its own place, and no result needs both." }
   }
   ```

   - `slices` stand in the order they can be built, so `needs` names only
     slices listed before.
   - `lines` are the numbered lines whose request the slice delivers. A line
     that asks for two things goes to both slices. `context` holds the lines
     that ask for nothing, such as background. Every numbered line has to be in
     one of them, so read each line before you call it context: a line that
     states something that must hold is never context.
   - `dropped` holds `{ "lines", "why" }` for a line that no slice delivers.
     The only reasons are that the owner's own later words took it back, or
     that another open issue owns it. Name the words or the issue in `why`.
   - `whole` is `{ "slice": "<key>", "criterion": "<its acceptance line, without the checkbox>" }`
     or `{ "none": "<why no result needs the parts together>" }`.
   - `replaces` lists the older issues that route 3 of "Other open issues"
     found this issue replaces, as numbers such as `[62]`. The script names
     them in every slice's supersedes record. Leave it out when there are none.
   - Choose each slice's `labels` as "Refine requests, labels, closing" says.
   - `title` runs to at most 100 characters and `gives` to at most 200, and
     both are read by the owner in the comment on the original issue.

4. Run the script with `check`, which writes nothing and names every fault of
   the plan. Correct the plan or a body until it finds none, then run the same
   command with `file` in place of `check`:

   ```
   ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/slices.mjs" check --repository=$INPUTS.repository --issue=$INPUTS.issue --plan="$ARTIFACTS_DIR/pbi/split/plan.json"
   ```

   `file` creates the issues in Backlog, links each one behind the slices it
   needs and behind whatever the original waits for, posts the comment that
   lists them on the original, and marks each one as replacing the original.
   When it stops with an error, run it again with the same plan: it keeps what
   it already filed. When it then says the issue was split already, run
   `finish`, as below.

When you close the issue instead of refining it, whatever the reason, first run
the command with `clear` in place of `check` and without `--plan`. It closes
what an earlier split that never finished left behind, and does nothing when
there is none.

When the script says the issue cannot be split because its build has started,
declare `blocked` and name the branch or the Status it names, so the owner can
decide whether to finish that build. When the issue is not labelled
`Effort 13 - Epic` and one pull request can deliver it, don't block: keep it
whole and refine it.

Leave the original's body, labels and Project Status unchanged. The new issues
replace it, so the queues skip it, the refine queue brings each new issue to
this step like any other Backlog issue, and the original closes once all of
them are delivered. Issues that wait for the original wait until then too.
Read the new issues and the comment back, then declare `advanced`.

### When the issue was split before

When this issue already has a comment headed `## Split into separate issues`,
don't split it again and don't refine it. Run:

```
ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/slices.mjs" finish --repository=$INPUTS.repository --issue=$INPUTS.issue
```

It marks each open issue the comment lists as replacing this one, where a
split that stopped halfway had not, and prints each issue's state. While any
is open, declare `advanced`. Once all are closed, compare what they delivered
with this issue's request. An issue closed as `not_planned` delivered nothing
itself, so read why it was closed. When every result was delivered, or its
issue closed as a duplicate of one that delivers it, close this issue as the
"Close instead of refining" section says and declare `closed`. When a result
is missing, declare `blocked`, with a `question` that names it and asks
whether the owner still wants it. When the direction already holds the owner's
answer and it is yes, open one Backlog issue that asks for the missing result
in the owner's words, as the "Created issues" paragraph of that skill says,
and then close this issue. When it is no, close this issue.

## The body

Replace the issue body with this shape, keeping the issue's original text
word for word under `## Request` as a quote, every line prefixed with `> `,
so its own headings never read as this body's sections (on a body that is
already a spec, keep its `## Request` as it is). If the original text has
`<!-- pbi-discovery <ref> -->` lines, keep them in that quote, because the
build queue reads them to start the owner's issues before the ones
pbi-discovery-queue filed. A chore's body has the same shape without
`## Examples`, as the list under it says:

```markdown
<!-- archon:spec kind=<feature|design|bug|chore> -->

## Request

> <the original issue text, every line quoted>

## Goal

<one or two sentences, in the player's or user's terms>

## Examples

### E1: <a short name in plain words>

<Two to four whole sentences that tell what the player or user does, in
order, and exactly what they then see, with real values.>

Without this change, <what goes wrong for the player or user, in one sentence>.

Source: "<the source sentence, quoted whole>" (`path:line`, or "issue body")

### E2: ...

## Design decisions

1. <the open question in a few words>: <the choice>. <why>

## Questions for the owner

### Q1: <one question in plain words, ending with a question mark>

<Three to six whole sentences that say what the issue is for, what is
still open, and what the choice changes for the owner.>

- `<option-id>` <Label>: <what the owner, player or user then gets, in a sentence or two>
- `<option-id>` <Label>: <what the owner, player or user then gets, in a sentence or two>

Recommended: `<option-id>` (<low, medium or high> confidence), <why, in a sentence or two>

## Acceptance criteria

- [ ] E1: <the observable result, one line>
- [ ] E2: ...
- [ ] Keeps: <behavior a player or user has today that must still work>
- [ ] Measured: <what is measured>, by `<command>`: <the bound as the request states it>

## Out of scope

- <what a reader might expect that this issue does not do>
```

- `## Implementation notes` holds nothing but the supersedes record, which
  names each older issue this one replaces (route 3 of "Other open
  issues"). Leave the section out when there is none, and put it last when
  there is. When the body you replace already has a supersedes record, keep
  it word for word, adding any new number to its list, because without the
  record the build queue can build the design this issue replaced. The
  record takes this shape, with the issue numbers as a JSON list:

  ~~~markdown
  ## Implementation notes

  ### supersedes

  ```json
  [62]
  ```
  ~~~
- `kind`: `feature` adds behavior a player or user sees; `design` changes
  behavior they already see; `bug` fixes behavior that contradicts its
  source. `chore` is the kind described above.
- `## Questions for the owner` holds the design choices you leave to the
  owner, as "Questions for the owner" below says. Leave the section out when
  there are none, which is most of the time.
- A chore's body has no `## Examples` section, and its `## Goal` is written
  in a maintainer's terms. Each of its acceptance lines states one thing
  that is true once the chore is done, and how a maintainer checks it: a
  command and the result it gives, or a file and what it holds. Its
  `Keeps:` and `Measured:` lines follow the rules below, like any spec's.
- An example is behavior that today's code gets wrong or lacks, so a test
  written for it fails on the default branch before anything changes. The
  build refuses a first test that already passes, so behavior the code
  already has is never an example, and neither is a time, a rate, a size or
  every check passing.
- How the game looks, such as a colour, a glow, a fade or a shape, is an
  example when today's game lacks it, even though no test can see a
  rendered frame. The build makes it without a failing test, and the render
  check must then show it in frames of the game. Write it as what a player
  sees and from where, in an example of its own, apart from behavior that a
  test can check. Describe the look in the words the owner used and in what
  a person would say on seeing it, such as "the beam looks like a cone". The
  render check holds the frame to those words, as "The owner's words are
  the standard" in the stage rules says. A number that the request does not
  state, such as how wide or how faint, is your guess at how to get that
  look, so put it under `## Design decisions` as a starting value and say
  there that the look decides, not the value. Choose the value by picturing
  the whole thing at its real size from where the player stands: a beam
  tens of metres long that grows from 0.8 to 1.8 metres across is twice as
  wide and still looks like a tube.
- Write as few examples as cover the request, each one concrete (real
  values, a real screen or command, the exact result) and checkable by one
  test. An example names only what a player or user observes, never how the
  code does it.
- Behavior the change must not break goes in a `Keeps:` line, and a result
  that only a measurement shows goes in a `Measured:` line with the command
  that measures it and the bound as the request states it. A `Measured:`
  line is for a number that a command prints at the pull request's newest
  commit, never for how the game looks, because the test-first build never
  builds that line. A result that only the merged code can show is no
  `Measured:` line either: it goes to a follow-up issue, as "A result only
  the merged code can show" below says. Write only the ones the request or
  its sources name. Never write a line saying the checks stay green, because
  every build already needs that.
- When the request states a result, such as a number, a bound or a
  behavior, the spec keeps it as stated. When you think it cannot be met as
  written, or should be looser, do not loosen it or leave it out: declare
  `blocked` and put the question for the owner in `question`.
- Quote each source line exactly as it is written. Where no source settles
  a question, either ask the owner as "Questions for the owner" says, or
  decide it yourself as the stage rules' "No one is watching" says and list
  it under `## Design decisions`. An example that rests on such a choice
  cites that decision, or the question's id, as its source.
- One acceptance line per example, in the same order, then the `Keeps:` and
  `Measured:` lines.
- Write the body to a UTF-8 file, check it with
  `node $INPUTS.dod_guard/lib/github-text-check.mjs --kind=issueBody --file=<path>`,
  apply it with `gh issue edit $INPUTS.issue --repo $INPUTS.repository --body-file <path>`,
  and read the body back.

## A result only the merged code can show

The merge check refuses a pull request while any line of its checklist is
unticked, and the build ticks a `Measured:` line only with its command's
output at the pull request's newest commit. So a request such as "Done when
the next daily review over an evening with several working runs shows no
pick timeouts" must never become an acceptance line. Only the merged fix,
running in the queues, can produce that result, and a line like it stopped
issue #89's pull request #108 at the merge check on every tick, until the
owner moved the line to follow-up #121 by hand.

A result belongs in a follow-up when no command run at the pull request's
newest commit can print it, because it needs the merged code running in
normal use over time: a later daily review, a later queue run, a busy
evening. It stays a `Measured:` line when a command prints it at that
commit, such as a count, a build time or a frame time, and it stays an
example when a test of the change can show it. A look is neither: it is
never a `Measured:` line and never moves to a follow-up, so a look stays an
example, as above. When you cannot tell which a result is, treat it as one a
command prints at the commit, so the line stays.

For a result that belongs in a follow-up:

1. Find the command that prints the result when run from the repository's
   root on the default branch, as the request names it or as #121 names the
   daily review's collect command. The follow-up queue runs that command
   once this issue has closed.
2. Write a JSON file, `$ARTIFACTS_DIR/pbi/follow-up.json`, with three
   strings: `what` (what is measured, in a few words), `command` (the one
   command, with no backtick in it) and `words` (the owner's bound on one
   line, word for word, with no backtick in it).
3. Run this, which files the follow-up on the Project in Backlog as an issue
   that changes no code and that no queue refines or builds, and posts a
   comment on this issue that names it:

   ```
   ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/result-follow-up-file.mjs" file --repository=$INPUTS.repository --issue=$INPUTS.issue --spec="$ARTIFACTS_DIR/pbi/follow-up.json"
   ```

   It prints JSON. When it stops with an error after it filed the
   follow-up, run it again with the same arguments: it finds the follow-up it
   filed and finishes, and files no second one.
4. Write the spec with no example and no acceptance line for that result,
   and put the printed `outOfScope` line, as printed, in `## Out of scope`.
5. When the body already holds a `Measured:` line for such a result, run the
   same command with `move` in place of `file`: it also takes that line off
   the checklist and adds the follow-up to `## Out of scope` itself. It takes
   the line only when `words` is all of the line's bound, which is the text
   after `Measured:` or after the command's closing backtick and colon.

The owner's bound goes to the follow-up unchanged. Never shorten, loosen or
drop it, as the rule above says. When the script refuses the words, as it
does for a backtick, for more than one line, or for words that are only part
of a line's bound, declare `blocked` and put the question for the owner in
`question`. Name the follow-up and the moved result in `summary`.

## Questions for the owner

The owner wants to make the design choices that matter, and will not read a
whole spec to approve it. Until 2026-12-05 the step after this one asked the
owner to approve every feature's examples, often 5,000 characters, while the
choices that shaped them sat under `## Design decisions`, made by this
stage. The owner asked for real refinement questions instead. So you now
ask the owner the few choices that are theirs to make, each as a question
with a short explanation and two or three options, and the step after this
one shows each question on its own as a choice the owner answers with one
tap. A spec with no question goes to Todo with nobody asked.

Nobody answers during your run, as the stage rules say, so you never wait
for an answer. You write the questions into the body and finish, and the
owner answers after your run has ended.

Ask a choice only when all of these hold:

- It changes what a player or user sees, hears or can do. Naming, file
  layout, internal structure and how the code is built are never questions.
- No source settles it: not the issue, its comments, the owner's earlier
  answers, the repository's instructions or the design documents.
- Two or three options each fit the request, and you cannot tell from the
  sources which one the owner wants.

Ask at most four questions. When more choices are open, ask the four that
change the most for a player or user, and decide the rest yourself under
`## Design decisions`, as the stage rules' "No one is watching" says. Ask
none when nothing is open, which is the usual case, and a chore rarely has
one.

Write the rest of the body as if the owner picked every recommended option:
the examples, acceptance lines and design decisions all follow the
recommended option. A spec the owner answers with every recommendation then
needs no further change.

Write each question in this shape, under `## Questions for the owner`, as
"The body" shows:

- The heading is `### Q<n>: <question>`, numbered from Q1. The question is
  one sentence that ends with a question mark and runs to at most 300
  characters. Ask it in terms of what the owner, a player or a user gets,
  never in terms of how the code decides something.
- An explanation follows, as one or two paragraphs of whole sentences,
  between 150 and 1,500 characters. Most need three to six sentences. Say
  what the issue is for, the way the owner would notice the problem, then
  what is still open, and then what the choice changes for the owner. The
  step after this one shows it under the question, and without it the
  owner cannot tell what they are being asked.
- Two or three option lines follow, each
  `` - `<option-id>` <Label>: <what the owner, player or user then gets> ``.
  The id is lowercase words joined by hyphens, such as `locked-for-run`,
  and is never `other`, because the owner always gets an Other choice with
  a box for their own words. The label is the text of a button, so it runs
  to at most 40 characters. The text after the colon is a sentence or two
  of at most 300 characters, and it says what the owner ends up with and
  what they give up.
- One line `` Recommended: `<option-id>` (<confidence> confidence), <why> ``
  names the option you would pick, with the reason in at most 300
  characters. The confidence is `low`, `medium` or `high`, and the owner
  sees it beside the recommendation. Say `high` when the sources lean
  clearly one way and only the final say is the owner's, and `low` when
  every option fits about as well.
- Nothing else goes in the section.

The step after this one checks that shape. A question with a fault is never
put to the owner: the issue stops with every fault named, and this stage
runs again to fix them. So read the section back before you declare
`advanced`.

### Write each question for someone who has forgotten the issue

The owner reads each question alone in a list of things that wait for them,
often on a phone, and often weeks after they last thought about the issue.
Above it they see only the repository, the issue's number and title, and a
link. They do not remember how the issue is worded. You have spent the
whole run inside the issue, so its words feel ordinary to you, but the
owner has to work each one out. Until 2026-12-12 a question was one
sentence of at most 200 characters with no explanation, and the owner
called the result illegible, because it was packed with the issue's own
shorthand and never said what the issue was for.

Write the question, its explanation, its options and its reason the way you
would explain the choice out loud to a colleague who has just walked in:

- Use full sentences, and keep the words that connect them, such as
  "because", "so" and "which means".
- A word that comes from the issue, the code or the workflow needs either
  a description in its place or an explanation the first time you use it.
  Ask whether someone who has never opened this repository would know what
  the word means. In the first example below, "queue run", "pick", "the
  digest" and "counts as replacing it" all fail that test.
- Say what each option means for the owner: what they will see, what stays
  on their plate, and what they could miss. An option that only describes
  what the code does tells the owner nothing.
- Leave out file names, function names, run ids, commit hashes and the
  names of stages, skills and scripts. Say what each thing is instead.
- When you notice that you recommend an option with `high` confidence and
  the other option costs the owner nothing they would notice, the choice is
  not theirs to make. Decide it under `## Design decisions` and ask nothing.

Here is a question the old rules produced. Every fact in it is right, and
the owner could not tell what was being asked:

```markdown
### Q1: When a queue run finishes an issue and then fails while picking its next one, which later run of that queue counts as replacing it?

- `next-run` The queue's next finished run: the digest names the queue's next completed run, even one that found nothing to do, as it already does for a run that failed before its first pick.
- `next-taken` The next run that takes an issue: the digest names the queue's next completed run that took an issue, and keeps listing the failed run until then.

Recommended: `next-run` (high confidence), because resuming the failed run only repeats a pick, and any completed run of the queue has already repeated it.
```

Here is the same question written for the owner:

```markdown
### Q1: When a queue fails only while choosing its next issue, how long should that failure stay on your daily list of failed runs?

Every day the daily review sends you a list of the workflow runs that failed and that nobody has dealt with, so that you can restart the ones that left work unfinished. It takes a failed run off that list once a later run has redone the same work. This issue fixes two cases where it gets that wrong. One of them is still open: a queue that works through your issues finishes one issue, and then fails while it chooses the next issue to work on. That failure left nothing unfinished, because the next time the queue starts, it simply chooses again. Today such a failure stays on your list until the finished issue is closed, which can take days.

- `next-run` Until the queue next finishes: the failure leaves your list as soon as that queue runs to the end again, even when that run found no issue to work on. You stop seeing failures that need nothing from you.
- `next-taken` Until the queue works on an issue: the failure stays on your list until a later run of that queue takes an issue and finishes. You see it for longer, often for several days when the queue has nothing to do.

Recommended: `next-run` (high confidence), because nothing is left to restart after such a failure, and the queue has chosen again by the time it next finishes, so the entry only adds noise to your list.
```

The second question is not a template. Its facts belong to one issue, so
take from it only how it explains things, and before you declare, reread
each question as someone who has never seen this repository.

When the owner has answered, the next pass of this stage gets the answers as
its direction, run together in one paragraph where each answer starts with
`- Q<n>,` and its question. Each answer gives the option the owner picked
and what it means, the owner's own words when they picked Other, or "not
answered". The same answers stay on the issue in the comment that quotes
them. On that pass:

1. Write each answer under `## Design decisions` as the owner's choice,
   with the question's id, for example
   `3. Ironman (Q1, the owner's choice): locked for the run.`
2. Where the owner picked an option other than the one you recommended,
   change the examples, acceptance lines and design decisions that rest on
   that question to follow the owner's option, and nothing else. Follow the
   owner's own words the same way, as the stage rules' "Direction" says.
   Decide a question the owner left unanswered yourself, as the recommended
   option.
3. Replace each example's citation of a question id with the design decision
   that now holds the answer.
4. Remove the whole `## Questions for the owner` section, and ask nothing
   more. The owner answers one round of questions per issue, and the step
   after this one stops an issue that asks a second round.

## Write the examples for the owner

The owner and the build both read a spec's examples, the owner often on a
phone and without the design documents open, so an example the owner cannot
follow tells them nothing. On 2026-12-03 the owner sent write-off
#58 back with "grammar, half of these are illegible", because each example
was written as three clipped fragments behind the labels `Observe:`,
`Source:` and `Why:`.

- Write whole sentences, each with its subject, its verb and its articles
  ("the player", "a hauler"). Give each action or result a sentence of its
  own, and never chain clauses with semicolons.
- Tell what happens in order: what the player or user does first, what they
  do next, and what they see at the end.
- The first time a term from the game or the product appears that a
  newcomer would not know, say in a few words what it is, for example "the
  runway, the number of days the station's supplies last". Name a screen by
  what it shows.
- Start the reason with "Without this change," so that it reads as what goes
  wrong when the issue is not built, never as a description of the game.
- Quote the source sentence whole, never cut off in the middle.
- When the body runs over the text check's cap, shorten the design
  decisions, the acceptance lines and the out-of-scope list first. Never
  save space by dropping words from an example.

Here is one example written this way:

```markdown
### E2: Running out of supplies is not a dead end

A test starts a run with 1 day of supplies and never sells anything, so the
player runs out of supplies. A distress call comes, and the next morning the
player wakes up with at least 2 days of supplies. The run then goes on and
reaches the night screen of day 7.

Without this change, a player who runs short is stuck, with no way to go on.

Source: "The loss never takes you below 2 days of supplies, so you always wake up with some grace." (`docs/GDD.md:368`)
```

Before you apply the body, reread every example as someone who has never
seen the game or the product, and rewrite any sentence that reader could
not follow.

## On a body that is already a spec

A build may already have started on the examples, so keep them stable.
When the direction is empty and no refine request is open, change nothing
in `## Examples` unless an example contradicts its source, or breaks the
rule above because the default branch already passes it or only a
measurement shows it. Fix only that example: correct it, or move it to a
`Keeps:` or `Measured:` line. A look that only a rendered frame shows is
not a measurement, so it stays an example, even when a direction says that
no test can fail first on it. When the direction carries the owner's answers
to their questions, change the examples as "Questions for the owner" says
and nothing else.

When the direction says the owner replied on the issue after its latest
refinement, it carries each reply in the owner's own words. Follow them as
the stage rules' "Direction" says. Change the design decisions, examples
and acceptance lines that a reply overrules to follow it, and nothing else.
A reply that overrules nothing changes nothing: leave the body as it is and
say so in `summary`. Change a `Keeps:` or `Measured:` line only when a reply
says so, except that a `Measured:` line whose result only the merged code
can show moves to a follow-up, as "A result only the merged code can show"
says.

When you move an example to a `Keeps:` or `Measured:` line, delete its
whole `### E<n>:` block and its `E<n>:` acceptance line, and leave every
other example, its id and its acceptance line exactly as they are. Never
renumber the examples that stay, because the test-first build marks each
example it finished by its id in a commit trailer, and a resumed build skips
the ids it finds there. Then post one comment on the issue, whether or not
the direction asked for one, headed `## Example moved to Keeps` or
`## Example moved to Measured`, that names the example, says why no test of it
can fail first on the default branch, and quotes the `Keeps:` or
`Measured:` line that now holds it, so the owner can see what moved without
being asked. An example whose result only the merged code can show leaves
the spec for a follow-up instead, as "A result only the merged code can
show" says, and the comment then quotes the follow-up's line.

The build runs each `Measured:` line's command at the pull request's newest
commit, and the merge check refuses a pull request with any unticked line.
No step compares a `Keeps:` or `Measured:` line's words with the owner's
request, so nothing would catch one that a later pass loosened. Change those
lines only as the owner's direction says, and move a result only the merged
code can show to a follow-up with its words unchanged.

## Refine requests, labels, closing

- Follow the "Refine requests" section of
  `$INPUTS.dod_guard/skills/refine-backlog-item/SKILL.md`:
  list the refine requests on the issue, treat the reason given for each as
  direction, and clear the ones you listed once you have read the body back
  and it says what you wrote.
- Follow that skill's "Choose labels" section and steps 1 and 2 of "Apply
  labels and verify". Then read the labels back and check that the issue has
  exactly one priority label, one effort label and at least one standard
  label.
- When there is nothing left to do on the issue, or route 1 or 2 of "Other
  open issues" applies, follow that skill's "Close instead of refining"
  section and declare `closed`.

Never change the issue's Project Status. The step after this one either
asks the owner the questions under `## Questions for the owner`, or, when
there are none, moves the issue to Todo. When the issue is linked behind an
issue the build queue cannot pick up next, that step does neither, and the
issue stays where it is.

Declare `advanced` once you have read the body and labels back and they
match what you wrote, chore or not, or once you have split the issue and
read the new issues and the comment on it back. Also declare `advanced` when you
stopped after linking this issue behind an issue whose `nextToBuild` is
false, once you have read the links back. Declare `closed` if you closed the
issue. Declare `blocked` only in the cases the stage rules allow, or when
the only way forward would be to loosen a result the issue states.
