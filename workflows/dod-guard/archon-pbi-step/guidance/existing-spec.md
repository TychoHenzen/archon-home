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
