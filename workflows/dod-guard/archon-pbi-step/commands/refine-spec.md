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

## The body

Replace the issue body with this shape, keeping the issue's original text
word for word under `## Request` as a quote, every line prefixed with `> `,
so its own headings never read as this body's sections (on a body that is
already a spec, keep its `## Request` as it is):

```markdown
<!-- archon:spec kind=<feature|design|bug|chore> -->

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

## Out of scope

- <what a reader might expect that this issue does not do>
```

- `kind`: `feature` adds behavior a player or user sees; `design` changes
  behavior they already see; `bug` fixes behavior that contradicts its
  source; `chore` changes nothing they see (tooling, docs, dependencies,
  internal structure). Every kind but `chore` waits for the owner's
  approval of its examples before any build starts.
- Write as few examples as cover the request, each one concrete (real
  values, a real screen or command, the exact result) and checkable by one
  test. An example names only what a player or user observes, never how the
  code does it.
- Quote each source line exactly as it is written. Where no source settles
  a question, decide it yourself as the stage rules' "No one is watching"
  says, and list it under `## Design decisions`; the example then cites that
  decision as its source.
- One acceptance line per example, in the same order.
- Write the body to a UTF-8 file, check it with
  `node C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/lib/github-text-check.mjs --kind=issueBody --file=<path>`,
  apply it with `gh issue edit $INPUTS.issue --repo $INPUTS.repository --body-file <path>`,
  and read the body back.

## On a body that is already a spec

The owner approves the examples as they read, and any change to the
`## Examples` section voids that approval. When the direction is empty and
no refine request is open, change nothing in `## Examples` unless an example
contradicts its source; then fix only that example. When the direction
carries the owner's answer to a spec approval, change the examples exactly
as it says and nothing else.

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
comment: only the owner approves. The step after this one moves a chore to
Todo, or asks the owner to approve the examples.

Declare `advanced` once the body and labels read back as written, `closed`
for a close, and `blocked` only for what the stage rules allow.
