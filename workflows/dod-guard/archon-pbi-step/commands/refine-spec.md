# Write the spec for one root

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`.

Issue: #$INPUTS.issue in $INPUTS.repository

Direction for this step (empty means none; follow it as the stage rules'
"Direction" says): $INPUTS.note

Why the queue sent it here: $INPUTS.reason

## What this stage decides

Refinement on this repository settles design only: what a player or user
will observe once the issue is done, and why. Implementation decides how.
So this stage writes no file list, no class or function names, no tasks, no
step plans and no `## Implementation notes` records, and it never edits the
repository. It reads code only to learn what a player or user sees today.

Read the issue and its comments, the repository's instructions (`AGENTS.md`,
`CLAUDE.md`) and the design sources they or the issue name: design
documents, specifications, the game rules. Every example below rests on a
line from one of them, or from the issue itself.

## First, decide whether it is a chore

A chore changes nothing a player or user observes: tooling, docs,
dependencies, internal structure, or performance work whose only result is
a measurement such as a frame time. A chore is refined and built by step
plans instead of examples, because the test-first build starts every
example with a test that must fail on today's code, and a chore has no such
example. In write-off #30, a frame-time chore was written as a spec, and
the build spent 37 test-first turns on it and left the frame slower.

When the body is already a spec, leave its kind as it is, unless the
direction says the issue is a chore, or none of its examples describes
behavior that today's code gets wrong. In either of those cases, treat the
issue as a chore.

For a chore, make `<!-- archon:spec kind=chore -->` the first line of the
issue body, in place of any marker line already there, and change nothing
else in it. Write the body to a UTF-8 file, then check the file, apply it to
the issue and read the issue back, following the last bullet under "The
body". Then declare `chore` as your outcome and stop there. Do not list or
clear refine requests, and do not apply labels, because refine-backlog-item
runs right after this stage, in the same step. It reads the refine
requests, writes the step plans, applies the labels and moves the issue to
Todo.

Every other issue continues below.

## The body

Replace the issue body with this shape, keeping the issue's original text
word for word under `## Request` as a quote, every line prefixed with `> `,
so its own headings never read as this body's sections (on a body that is
already a spec, keep its `## Request` as it is):

```markdown
<!-- archon:spec kind=<feature|design|bug> -->

## Request

> <the original issue text, every line quoted>

## Goal

<one or two sentences, in the player's or user's terms>

## Examples

### E1: <short name>

- Observe: <what a player or user does, and exactly what they then see>
- Source: > <the quoted line> (`path:line`, or "issue body")
- Why: <what goes wrong for them without it>

### E2: ...

## Design decisions

1. <the open question in a few words>: <the choice>. <why>

## Acceptance criteria

- [ ] E1: <the observable result, one line>
- [ ] E2: ...
- [ ] Keeps: <behavior a player or user has today that must still work>
- [ ] Measured: <what is measured>, by `<command>`: <the bound as the request states it>

## Out of scope

- <what a reader might expect that this issue does not do>
```

- `kind`: `feature` adds behavior a player or user sees; `design` changes
  behavior they already see; `bug` fixes behavior that contradicts its
  source. Each waits for the owner's approval of its examples before the
  test-first build starts.
- An example is behavior that today's code gets wrong or lacks, so a test
  written for it fails on the default branch before anything changes. The
  build refuses a first test that already passes, so behavior the code
  already has is never an example, and neither is a time, a rate, a size or
  every check passing.
- Write as few examples as cover the request, each one concrete (real
  values, a real screen or command, the exact result) and checkable by one
  test. An example names only what a player or user observes, never how the
  code does it.
- Behavior the change must not break goes in a `Keeps:` line, and a result
  that only a measurement shows goes in a `Measured:` line with the command
  that measures it and the bound as the request states it. Write only the
  ones the request or its sources name. Never write a line saying the checks
  stay green, because every build already needs that.
- When the request states a result, such as a number, a bound or a
  behavior, the spec keeps it as stated. When you think it cannot be met as
  written, or should be looser, do not loosen it or leave it out: declare
  `blocked` and put the question for the owner in `question`.
- Quote each source line exactly as it is written. Where no source settles
  a question, decide it yourself as the stage rules' "No one is watching"
  says, and list it under `## Design decisions`; the example then cites that
  decision as its source.
- One acceptance line per example, in the same order, then the `Keeps:` and
  `Measured:` lines.
- Write the body to a UTF-8 file, check it with
  `node C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/lib/github-text-check.mjs --kind=issueBody --file=<path>`,
  apply it with `gh issue edit $INPUTS.issue --repo $INPUTS.repository --body-file <path>`,
  and read the body back.

## On a body that is already a spec

The owner approves the examples as they read, and any change to the
`## Examples` section voids that approval. When the direction is empty and
no refine request is open, change nothing in `## Examples` unless an
example contradicts its source, or breaks the rule above because the
default branch already passes it or only a measurement shows it. Fix only
that example: correct it, or move it to a `Keeps:` or `Measured:` line.
When the direction carries the owner's answer to a spec approval, change
the examples exactly as it says and nothing else.

The owner's approval covers only `## Examples`, so nothing else catches a
`Keeps:` or `Measured:` line that a later pass loosened. Change those lines
only as the owner's direction says.

## Refine requests, labels, closing

- Refine requests: follow the "Refine requests" section of
  `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/refine-backlog-item/SKILL.md`
  to list them and treat each reason as direction, and clear the ones you
  listed once the body reads back.
- Labels: follow that skill's "Choose labels" section and steps 1 and 2 of
  "Apply labels and verify", then read the labels back: exactly one
  priority, one effort and at least one standard label.
- When the issue asks for nothing left to do, follow that skill's "Close
  instead of refining" and declare `closed`.

Never change the issue's Project Status, and never post a `## Spec approved`
comment: only the owner approves. The step after this one asks the owner to
approve the examples, or moves a spec they already approved to Todo.

Declare `chore` once a chore's marker line reads back, `advanced` once the
body and labels read back as written, `closed` for a close, and `blocked`
only for what the stage rules allow or for a stated result you would
otherwise loosen.
