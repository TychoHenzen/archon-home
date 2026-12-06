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

## What each example is held to

Each example ends with a `Source:` line that quotes the owner's own words.
Those words are what the frame must satisfy. The rest of the example is the
spec's reading of them, and any number in it, such as a width or a share of
brightness, is the spec's guess at how to get there. A still frame cannot
show metres or percentages, so do not try to confirm such a number by
estimating pixels. On 2026-12-06 this check passed tractor beams that the
owner had asked to be "conical" and "basically invisible" at the ship. It
measured the beam's width in pixels, called the widening "subtle", and let
through what the owner saw at one glance as a cylinder that was still more
than half opaque at its end.

Judge each after frame on its own first, before you open its before frame.
Picture a person who has never seen the game, who looks at the after frame
for a few seconds and is then asked to describe the thing the example is
about. The example is shown only if that person would describe it in the
owner's words without being prompted: they would call the beam a cone, and
they would not notice it at the ship. If you have to measure, compare
against the before frame, or explain why the effect is hard to see, then a
player does not see it.

The before frame is there only to show whether the branch caused the after
frame to look the way it does, so compare the two frames to decide that and
nothing else. If the after frame is closer than the before frame to what
the owner described, but still does not match it when you look at it by
itself, mark the example `missing`.

Judge from the shots taken from where a player sees the game in normal
play. A shot whose name ends in `-close` is a closer second view, so do not
pass an example on a `-close` shot alone. If the example is visible only in
a close-up or from an unusual angle, and not in the shots from a player's
normal view, mark it `missing` and write in `reason` that only the close-up
or the unusual angle shows it.

## How you judge each example

- Use `shown` when an after frame, seen on its own, shows what the owner's
  words describe, and its before frame does not. In `shots`, list the names
  of the shots that show it. A difference that a player would not notice,
  or one that has nothing to do with the example, does not count.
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
