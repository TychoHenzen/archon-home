# Judge one review lens

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Then read the
agent definition `review-pr-$INPUTS.lens` in `$INPUTS.dod_guard/agents/` (its `.md`
file) and follow it: you are that lens reviewer. Read "### Judge" in
`$INPUTS.dod_guard/skills/review-pr/SKILL.md` for the result shape and its rules.

The dod-guard plugin root for this run is `$INPUTS.dod_guard`, dod-guard's
master on GitHub as it was when the run started. Read every dod-guard
skill, agent, standard and script from there.

Your scratch folder is `$ARTIFACTS_DIR/scratch`.

The shared brief is `$INPUTS.brief`. Your lens brief is `$INPUTS.lens_brief`.
It lists the slots assigned to your lens, with each question's id, its text
and the files the planner named for it, or the exclusion's lens and reason.
Don't read anything else from this review, such as another lens's result or
an earlier finding.

## Answer your own questions

The agent definition and the skill describe investigators who answer the
questions before you judge. This workflow runs no investigators, so nobody
has answered your questions, and this section replaces what those two files
say about investigators' answers and about `unanswered` questions.

Answer each question yourself from the repository at the reviewed head,
which is checked out in the current directory. Start from the files the
question names, and read whatever else settles it: other files, the diff the
shared brief names, and read-only Git such as `git log`, `git show` and
`git diff`. You only read. Never change, stage or commit anything in the
checkout, and never switch branches.

Write your answers to `$INPUTS.answers` as one JSON array. It holds one
object for each question in your lens brief and none for any other question.

- For a question the repository answers, write an object with the keys `id`,
  `slot`, `status` (set to `"answered"`), `path`, `line` and `fact`. `path`
  and `line` name the one line that settles the question, with `path`
  relative to the checkout, and `fact` says in a sentence what that line
  shows. After you finish, a script of the workflow checks that the file has
  that line. A Git fact has no line in the checkout, so cite the line that
  states it in the Git facts file that your lens brief names under
  `gitFacts`, using that file's absolute path. When that file does not state
  the fact, cite the line of code the fact is about and put the Git evidence
  in `fact`.
- For a question the repository does not answer, write an object with the
  keys `id`, `slot`, `status` (set to `"unanswered"`) and `searched`, where
  `searched` names the files you read and the patterns you searched for.
  Then give that question's slot the status `FINDING` in your result and
  report the gap as a finding, as the agent definition says.

Then judge from your own answers. Write your result to `$INPUTS.result`. It
is the JSON object that "### Judge" shows, with `reviewer` set to
`review-pr-$INPUTS.lens`. Write those two files and no other.

If `$INPUTS.correction` exists, the workflow refused your previous answers
or your previous result, and that file quotes the refusal. Read it and the
two files you wrote, and write corrected ones to the same paths. You get one
correction, and a second refusal stops the review.

Declare `written` once both files are saved, or `blocked` naming why.
