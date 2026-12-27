## A result only the merged code can show

Use only a measurement supported by the follow-up queue's execute.mjs.
If the requested measurement has no supported read, preserve the owner's
bound and identify the missing capability before filing a follow-up.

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
   ARTIFACTS_DIR="$ARTIFACTS_DIR" node "$PACK_DIR/archon-pbi/scripts/result-follow-up-file.mjs" file --repository=<repository> --issue=<issue> --spec="$ARTIFACTS_DIR/pbi/follow-up.json"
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
