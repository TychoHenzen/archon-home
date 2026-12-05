# Judge whether a player can see each example

Issue: #$INPUTS.issue. The workflow rendered the game from the branch's base
(the `before/` frames) and from the branch (the `after/` frames), with the
same camera shots. You decide, from the frames alone, whether a player can
see each of the issue's examples in the game. Your verdict decides whether
the branch gets its pull request, so judge strictly. The repository's owner
found on 2026-12-05 that more than 30 finished PBIs had changed nothing a
player could see, which is why strictness matters.

## What you read

- `$ARTIFACTS_DIR/pbi/render/$INPUTS.issue/examples.md` holds the examples.
  Each example, under a heading `### E<n>`, describes what a player should
  see.
- `$ARTIFACTS_DIR/pbi/render/$INPUTS.issue/frames.md` lists each shot by
  name, the examples it was meant to show, and the paths of its before and
  after frames.
- Open every before frame and every after frame with the Read tool, and
  compare each pair.

Read nothing else. You do not see the code or what the session that set up
the shots said about them. This is deliberate, so that you judge from the
frames alone.

## How you judge each example

- Use `shown` when an after frame shows what the example says a player
  sees, and its before frame does not. In `shots`, list the names of the
  shots that show it. A difference that a player would not notice, or one
  that has nothing to do with the example, does not count.
- Use `missing` when no frame shows the example. Say in `reason` what the
  frames show instead, so the builder knows what to fix.
- Use `offscreen` when no still frame of the game could ever show the
  example, because the example is about something other than the picture,
  such as an error line in the log or a sound. Say in `reason` why. Do not
  use it for something a player could see if the shot had been set up
  better; that is `missing`.

## Your result

Your final output has an `examples` list with one entry per example in
`examples.md`. Each entry has the example's `id` (such as `E1`), its
`verdict` (`shown`, `missing` or `offscreen`), the `shots` that show it
(empty unless it is shown), and a `reason` of one or two sentences that
describes what you saw. Add a one-sentence `summary` of the whole verdict.
