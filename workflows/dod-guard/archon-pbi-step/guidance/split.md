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
   ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/slices.mjs" lines --repository=<repository> --issue=<issue>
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
   ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/slices.mjs" check --repository=<repository> --issue=<issue> --plan="$ARTIFACTS_DIR/pbi/split/plan.json"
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
ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/slices.mjs" finish --repository=<repository> --issue=<issue>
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
