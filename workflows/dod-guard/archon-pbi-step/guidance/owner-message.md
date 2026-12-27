## The message to the owner

The owner reads this message in a list of things that wait for them, often
on a phone, and often weeks after they last thought about the issue. They
cannot see this run, and they do not remember how the issue is worded. You
have spent the whole run inside the issue, so its words feel ordinary to
you, but the owner has to work each one out. Until 2026-12-11 this message
had to fit in 150 words, with one sentence for each part. The owner called
the result illegible, because it was packed with the issue's own shorthand
and never said what the issue was for.

Write the message the way you would explain the problem out loud to a
colleague who has just walked in. Use full sentences, keep the words that
connect them, such as "because", "so" and "which means", and let a sentence
run as long as its thought needs. The message has no length limit. Most
need between 150 and 300 words, and a message the owner can act on without
opening the issue is the right length, whatever that comes to.

The workflow shows the repository, the issue's number, its title and a link
to it above your message, so do not repeat the title. Write these parts in
this order, with a blank line between them:

1. The decision, as one question the owner could nearly answer from that
   sentence alone.
2. What the issue is for, in two to four sentences. Say what goes wrong
   today, or what is missing, in the way the owner would notice it, and
   then what the work changes.
3. Where the work stands. Say what is finished, name the one thing that
   stops the rest, and explain why the workflow cannot remove it without
   the owner. When the workflow already tried something in this run, say
   what it tried and why that did not work.
4. The choices, each on its own line starting with "(a)", "(b)" and so on.
   Each choice opens with a few words that name it, and then says what the
   workflow does next and what the owner gets or gives up.
5. The choice you recommend, and the reason.

Follow these rules for the words:

- Call the workflow "the workflow", never "I", because the owner cannot
  tell who "I" is.
- A word that comes from the issue, the code or the workflow needs either
  a description in its place or an explanation the first time you use it.
  Ask whether someone who has never opened this repository would know
  what the word means. In the example below, "pick", "tick" and "done-when
  line" all fail that test.
- Never put a summary in brackets in the middle of a sentence. Give it a
  sentence of its own.
- Say when each thing happens. Write "passes" for what is true now and
  "will show" for what can only be seen later.
- Leave out commit hashes, comment and run ids, acceptance-matrix rows
  (M9) and criterion labels (AC-8), stop codes, and the names of stages,
  skills and scripts. Say what each thing is instead, such as "the check
  that the full test suite passes" or "the step that opens the draft pull
  request". Name a file only when a choice is about that file.
- Evidence that the owner does not need in order to choose belongs in
  `reason`.

Here is a message the old rules produced. Every fact in it is right, and
the owner could not read it:

```text
Issue #89 (a queue's slow issue pick should end its tick quietly instead of failing the whole run) is fixed and has passed its tests and review, but it cannot merge. Its last done-when line says the next daily review over a busy evening shows no pick timeouts, and only the merged fix running in the queues can show that.

(a) I file a follow-up issue that holds that line word for word, merge the fix and close #89. The follow-up stays open until a daily review after a busy evening shows no pick timeouts.
(b) I drop the line, merge the fix and close #89, relying on the tests that show a slow pick ends its tick quietly.

I recommend (a), because it keeps your check without holding back a fix whose tests already pass
```

Here is the same message written for the owner:

```text
Can the fix for issue #89 be merged before its last check has been made?

Issue #89 is about the queues that work through your issues. Each time a queue starts, it first chooses which issue to work on, and sometimes that choice takes longer than the queue allows. Today the whole run then counts as failed, and you get an alert about it. The fix makes a slow choice end that run quietly, so the queue simply chooses again the next time it starts.

The fix is written, its tests pass and its review is done. It is not merged because the issue lists one more check, which is that the daily review of the queues, after a busy evening, reports no run that failed this way. Nobody can make that check until the fix is merged and running in the queues, so the issue can never pass it first, and the workflow may not drop a check you wrote.

(a) Merge now and check later. The workflow merges the fix, closes #89, and opens a new issue that carries your check word for word. The new issue stays open until a daily review after a busy evening reports none of these failures.
(b) Merge now and drop the check. The workflow merges the fix and closes #89, and you rely on the tests alone to show that a slow choice no longer fails a run.

The workflow recommends (a), because you keep the check you asked for and the fix does not wait for it.
```

The second message is not a template. Its facts belong to issue #89, so
take from it only how it explains things, and before you declare, reread
your own message as someone who has never seen this repository.
