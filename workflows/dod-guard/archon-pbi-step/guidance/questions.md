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
