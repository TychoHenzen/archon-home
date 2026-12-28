# Render the examples of one spec issue

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Your
discoveries folder is `$ARTIFACTS_DIR/pbi/discoveries`.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read only the dod-guard
sections and scripts needed for this stage, from that copy.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

Issue: #$INPUTS.issue in $INPUTS.repository. The build of its branch is
finished and pushed, and the workflow has checked the branch out. The render
check is there so that a reviewer can confirm a player would see the change
in the game before the branch gets its pull request. On 2026-12-05 the
repository's owner found that more than 30 finished PBIs had left the game
looking the same as its first prototype, because no step had ever looked at
the rendered game. Your job is to set up and render the shots that show each
example, so that a separate reviewer can judge the frames afterwards.

## What you do

1. Read the examples in `$ARTIFACTS_DIR/pbi/render/$INPUTS.issue/examples.md`.
   Each example, under a heading `### E<n>`, describes what a player sees.
2. Read `$ARTIFACTS_DIR/pbi/render/$INPUTS.issue/state.json`. Its `tool` is
   the capture tool, which the workflow checked out from the default branch,
   and the tool's shot format is at the top of `capture.gd` in the same
   folder. Read that format, the repository's instructions (`CLAUDE.md`),
   and the input actions in `project.godot` and `Data/controls.json`. Read
   the branch's own changes with `git diff` against the `base` commit that
   `state.json` records, so you know where in the game the change shows.
3. Write a shots file at `$ARTIFACTS_DIR/pbi/render/$INPUTS.issue/request.json`.
   It holds a JSON list of 1 to 12 shots. Each shot has a unique `name` made
   of lowercase letters, digits and dashes, and an `examples` list with the
   ids of the examples it means to show, besides the capture fields that
   `capture.gd` describes. Give every example at least one shot taken from
   where a player stands or moves in normal play, at the distance the
   example describes. The reviewer passes an example only if a shot from
   that position shows it. You may add a closer shot of the same thing as a
   second view. Give it a name ending in `-close`, so the reviewer can tell
   it apart from the normal-distance shot. In each shot, trigger the input
   actions that put the game in the state the example describes, such as
   selecting an in-game tool.
4. Render the shots with
   `ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/render-cli.mjs" capture --dir="$ARTIFACTS_DIR/pbi/render/$INPUTS.issue" --shots="$ARTIFACTS_DIR/pbi/render/$INPUTS.issue/request.json"`.
   The command renders every shot from the base and from the branch. This
   takes about a minute and opens a game window. When it finishes, it lists
   each shot's two frames and whether they changed. Before it renders, it
   refuses a shot that uses a key the tool does not read, at the top of a
   shot or inside another key, and an error names each such shot and key.
   The tool ignores such a key, so do not keep it: reach the game's state
   with keys the tool knows, such as a debug input action through `press`.
   The keys it knows are in `shotKeys` in `state.json`.
5. Open the after frames with view_image and check that each one shows
   what you meant it to show. When a shot misses, move the camera or change
   the actions, and render again. Stop after four renders.

Every example needs at least one shot that lists it. When no shot that the
capture format allows can show an example, for example because the example
is about an error in the log, still give it the shot that comes closest, and
say so in your summary.

You only render. Do not change, commit or push anything in the repository,
and write files only in `$ARTIFACTS_DIR/pbi/render/$INPUTS.issue/`. The
workflow checks that the checkout is unchanged after you finish.

## Your result

Your final output has an `outcome` field, which is `advanced` or `blocked`,
and also `summary`, `blocked`, `unblocks_when` and `question` fields. Report
`advanced` once the last render has saved every shot. Do this even if the
frames do not show the change, since a separate reviewer will judge them. In
`summary`, say which shot you meant for which example. Each example's
`Source:` line quotes the owner's own words, and the reviewer holds the
frames to those words, as "The owner's words are the standard" in the stage
rules says. So also say in `summary`, for each example, whether its
normal-play frame matches those words when you look at it on its own, and
what it shows when it does not. Report `blocked` only
when the capture itself keeps failing, and put its error in `blocked`.
