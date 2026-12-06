# Verify the investigators' answers

Read `$PACK_DIR/archon-pbi/stage-rules.md` and follow it. Then read
"### Verify" in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/review-pr/SKILL.md` and the cheap-output
verification rule in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/standards/model-routing.md`.

The workflow has already merged the investigators' answers, using
review-findings.mjs `answers`, and found the checkout clean. Check every answer
in the answers files in the `answers` folder of `$INPUTS.dir` against the
cheap-output verification rule you just read, treating `$INPUTS.head` as the
accepted head. Each investigator batch has one answers file there, and its
questions are in the file of the same name in the `batches` folder. For each
answered entry, open the path and line it cites and confirm that its fact is
there. For each unanswered entry, confirm that it names the search the
investigator ran: the files it read or the patterns it searched for.
Investigators cannot run Git, so an entry may cite the Git facts file that
`gitFacts.path` in the review folder's `brief.json` names. When an entry is
unanswered because that file does not state the Git fact it needs, count it as
a search that was run. Write no file.

Report `failed` in your output as an array with one entry per failing batch,
giving the batch name from its file and the gap: what is missing or wrong in
its answers. When every batch passes, report an empty array. The workflow does
not send a failed batch back to its investigator. It passes the batch's
questions to the lens judges as unanswered, along with your gap, so in each gap
name the files and lines a judge should read to settle those questions.
